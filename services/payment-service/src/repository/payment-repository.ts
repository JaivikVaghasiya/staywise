import { randomUUID } from "node:crypto";
import type pg from "pg";

export type PaymentStatus = "INITIATED" | "AUTHORIZED" | "CAPTURED" | "VOIDED" | "REFUNDED" | "FAILED";
type MockMode = "ok" | "decline" | "capture_fail" | "capture_timeout" | "error";

export class PaymentError extends Error {
  constructor(
    public readonly code: "INVALID_ARGUMENT" | "NOT_FOUND" | "FAILED_PRECONDITION" | "UNAVAILABLE",
    message: string,
  ) {
    super(message);
    this.name = "PaymentError";
  }
}

export interface PaymentView {
  paymentId: string;
  bookingId: string;
  amountMinor: number;
  refundedMinor: number;
  currency: string;
  status: PaymentStatus;
  providerRef: string;
  failureReason: string;
  operationId: string;
}

function resolveMockMode(token: string): MockMode {
  switch (token) {
    case "tok_decline":
      return "decline";
    case "tok_capture_fail":
      return "capture_fail";
    case "tok_capture_timeout":
      return "capture_timeout";
    case "tok_error":
      return "error";
    default:
      return "ok";
  }
}

function mapPayment(row: Record<string, unknown>, operationId?: string): PaymentView {
  return {
    paymentId: row.id as string,
    bookingId: row.booking_id as string,
    amountMinor: Number(row.amount_minor),
    refundedMinor: Number(row.refunded_minor),
    currency: String(row.currency).trim(),
    status: row.status as PaymentStatus,
    providerRef: row.provider_ref as string,
    failureReason: (row.failure_reason as string | null) ?? "",
    operationId: operationId ?? (row.auth_operation_id as string),
  };
}

async function insertOutbox(
  client: pg.PoolClient,
  eventType: string,
  correlationId: string,
  view: PaymentView,
): Promise<void> {
  const eventId = randomUUID();
  const envelope = {
    eventId,
    eventType,
    eventVersion: 1,
    occurredAt: new Date().toISOString(),
    producer: "payment-service",
    correlationId,
    data: {
      paymentId: view.paymentId,
      bookingId: view.bookingId,
      amountMinor: view.amountMinor,
      currency: view.currency,
      status: view.status,
      providerRef: view.providerRef,
      failureReason: view.failureReason || null,
    },
  };
  await client.query(
    `INSERT INTO outbox_events (id, event_type, event_version, routing_key, correlation_id, payload)
     VALUES ($1, $2, 1, $2, $3, $4::jsonb)`,
    [eventId, eventType, correlationId, JSON.stringify(envelope)],
  );
}

export class PaymentRepository {
  constructor(private readonly pool: pg.Pool) {}

  async ping(): Promise<void> {
    await this.pool.query("SELECT 1");
  }

  async authorizePayment(params: {
    operationId: string;
    bookingId: string;
    amountMinor: number;
    currency: string;
    paymentToken: string;
    correlationId: string;
  }): Promise<PaymentView> {
    if (params.amountMinor <= 0) {
      throw new PaymentError("INVALID_ARGUMENT", "amount_minor must be > 0.");
    }
    const mode = resolveMockMode(params.paymentToken);
    if (mode === "error") {
      throw new PaymentError("UNAVAILABLE", "Mock payment provider temporarily unavailable.");
    }

    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const existingOp = await client.query(
        "SELECT response_json FROM payment_operations WHERE operation_id = $1",
        [params.operationId],
      );
      if (existingOp.rowCount) {
        await client.query("COMMIT");
        return existingOp.rows[0].response_json as PaymentView;
      }

      const paymentId = randomUUID();
      const providerRef = `mock_${paymentId.slice(0, 12)}`;
      const status: PaymentStatus = mode === "decline" ? "FAILED" : "AUTHORIZED";
      const failureReason = mode === "decline" ? "Card declined by mock provider." : null;

      const res = await client.query(
        `INSERT INTO payments (
          id, booking_id, mock_mode, amount_minor, refunded_minor, currency,
          status, auth_operation_id, provider_ref, failure_reason
        ) VALUES ($1,$2,$3,$4,0,$5,$6,$7,$8,$9)
        RETURNING *`,
        [
          paymentId, params.bookingId, mode, params.amountMinor, params.currency.toUpperCase(),
          status, params.operationId, providerRef, failureReason,
        ],
      );
      const view = mapPayment(res.rows[0], params.operationId);

      await client.query(
        `INSERT INTO payment_operations (operation_id, operation_type, payment_id, response_json)
         VALUES ($1, 'AUTHORIZE', $2, $3::jsonb)`,
        [params.operationId, paymentId, JSON.stringify(view)],
      );

      await insertOutbox(
        client,
        status === "AUTHORIZED" ? "payment.authorized" : "payment.failed",
        params.correlationId,
        view,
      );

      await client.query("COMMIT");
      if (status === "FAILED") {
        throw new PaymentError("FAILED_PRECONDITION", failureReason!);
      }
      return view;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async capturePayment(params: {
    operationId: string;
    paymentId: string;
    correlationId: string;
    timeoutDelayMs: number;
  }): Promise<PaymentView> {
    let simulateTimeoutDelay = false;
    let result: PaymentView;

    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const existingOp = await client.query(
        "SELECT response_json FROM payment_operations WHERE operation_id = $1",
        [params.operationId],
      );
      if (existingOp.rowCount) {
        await client.query("COMMIT");
        return existingOp.rows[0].response_json as PaymentView;
      }

      const rowRes = await client.query("SELECT * FROM payments WHERE id = $1 FOR UPDATE", [params.paymentId]);
      if (!rowRes.rowCount) {
        throw new PaymentError("NOT_FOUND", "Payment not found.");
      }
      const row = rowRes.rows[0];
      const currentStatus = row.status as PaymentStatus;
      const mode = row.mock_mode as MockMode;

      if (currentStatus === "CAPTURED") {
        const view = mapPayment(row, params.operationId);
        await client.query(
          `INSERT INTO payment_operations (operation_id, operation_type, payment_id, response_json)
           VALUES ($1, 'CAPTURE', $2, $3::jsonb)`,
          [params.operationId, params.paymentId, JSON.stringify(view)],
        );
        await client.query("COMMIT");
        return view;
      }
      if (currentStatus !== "AUTHORIZED") {
        throw new PaymentError("FAILED_PRECONDITION", `Cannot capture payment in status ${currentStatus}.`);
      }

      if (mode === "capture_fail") {
        const updated = await client.query(
          "UPDATE payments SET status = 'FAILED', failure_reason = 'Capture rejected by mock provider.', updated_at = NOW() WHERE id = $1 RETURNING *",
          [params.paymentId],
        );
        const view = mapPayment(updated.rows[0], params.operationId);
        await client.query(
          `INSERT INTO payment_operations (operation_id, operation_type, payment_id, response_json)
           VALUES ($1, 'CAPTURE', $2, $3::jsonb)`,
          [params.operationId, params.paymentId, JSON.stringify(view)],
        );
        await insertOutbox(client, "payment.failed", params.correlationId, view);
        await client.query("COMMIT");
        throw new PaymentError("FAILED_PRECONDITION", view.failureReason);
      }

      const updated = await client.query(
        "UPDATE payments SET status = 'CAPTURED', updated_at = NOW() WHERE id = $1 RETURNING *",
        [params.paymentId],
      );
      result = mapPayment(updated.rows[0], params.operationId);
      await client.query(
        `INSERT INTO payment_operations (operation_id, operation_type, payment_id, response_json)
         VALUES ($1, 'CAPTURE', $2, $3::jsonb)`,
        [params.operationId, params.paymentId, JSON.stringify(result)],
      );
      await insertOutbox(client, "payment.captured", params.correlationId, result);
      await client.query("COMMIT");

      if (mode === "capture_timeout") {
        // Persist CAPTURED first, then sleep past caller deadline to simulate ambiguous timeout.
        simulateTimeoutDelay = true;
      }
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }

    if (simulateTimeoutDelay) {
      await new Promise((resolve) => setTimeout(resolve, params.timeoutDelayMs));
    }
    return result;
  }

  async voidAuthorization(operationId: string, paymentId: string, reason: string): Promise<PaymentView> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const existingOp = await client.query(
        "SELECT response_json FROM payment_operations WHERE operation_id = $1",
        [operationId],
      );
      if (existingOp.rowCount) {
        await client.query("COMMIT");
        return existingOp.rows[0].response_json as PaymentView;
      }

      const rowRes = await client.query("SELECT * FROM payments WHERE id = $1 FOR UPDATE", [paymentId]);
      if (!rowRes.rowCount) {
        throw new PaymentError("NOT_FOUND", "Payment not found.");
      }
      const row = rowRes.rows[0];
      const currentStatus = row.status as PaymentStatus;
      let view: PaymentView;

      if (currentStatus === "VOIDED" || currentStatus === "FAILED") {
        view = mapPayment(row, operationId);
      } else if (currentStatus === "AUTHORIZED") {
        const updated = await client.query(
          "UPDATE payments SET status = 'VOIDED', failure_reason = $2, updated_at = NOW() WHERE id = $1 RETURNING *",
          [paymentId, reason || "Voided by orchestrator."],
        );
        view = mapPayment(updated.rows[0], operationId);
      } else {
        throw new PaymentError("FAILED_PRECONDITION", `Cannot void payment in status ${currentStatus}.`);
      }

      await client.query(
        `INSERT INTO payment_operations (operation_id, operation_type, payment_id, response_json)
         VALUES ($1, 'VOID', $2, $3::jsonb)`,
        [operationId, paymentId, JSON.stringify(view)],
      );
      await client.query("COMMIT");
      return view;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async refundPayment(operationId: string, paymentId: string, amountMinor: number): Promise<PaymentView> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const existingOp = await client.query(
        "SELECT response_json FROM payment_operations WHERE operation_id = $1",
        [operationId],
      );
      if (existingOp.rowCount) {
        await client.query("COMMIT");
        return existingOp.rows[0].response_json as PaymentView;
      }

      const rowRes = await client.query("SELECT * FROM payments WHERE id = $1 FOR UPDATE", [paymentId]);
      if (!rowRes.rowCount) {
        throw new PaymentError("NOT_FOUND", "Payment not found.");
      }
      const row = rowRes.rows[0];
      const currentStatus = row.status as PaymentStatus;
      const total = Number(row.amount_minor);
      const alreadyRefunded = Number(row.refunded_minor);

      if (currentStatus !== "CAPTURED" && currentStatus !== "REFUNDED") {
        throw new PaymentError("FAILED_PRECONDITION", `Cannot refund payment in status ${currentStatus}.`);
      }
      if (amountMinor <= 0 || alreadyRefunded + amountMinor > total) {
        throw new PaymentError("INVALID_ARGUMENT", "Refund amount exceeds remaining captured balance.");
      }

      const nextRefunded = alreadyRefunded + amountMinor;
      const updated = await client.query(
        "UPDATE payments SET refunded_minor = $2, status = 'REFUNDED', updated_at = NOW() WHERE id = $1 RETURNING *",
        [paymentId, nextRefunded],
      );
      const view = mapPayment(updated.rows[0], operationId);
      await client.query(
        `INSERT INTO payment_operations (operation_id, operation_type, payment_id, response_json)
         VALUES ($1, 'REFUND', $2, $3::jsonb)`,
        [operationId, paymentId, JSON.stringify(view)],
      );
      await client.query("COMMIT");
      return view;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async getPaymentStatus(paymentId?: string, operationId?: string): Promise<PaymentView> {
    let res;
    if (paymentId) {
      res = await this.pool.query("SELECT * FROM payments WHERE id = $1", [paymentId]);
    } else if (operationId) {
      const opRes = await this.pool.query(
        "SELECT response_json FROM payment_operations WHERE operation_id = $1",
        [operationId],
      );
      if (opRes.rowCount) {
        return opRes.rows[0].response_json as PaymentView;
      }
      res = await this.pool.query("SELECT * FROM payments WHERE auth_operation_id = $1", [operationId]);
    } else {
      throw new PaymentError("INVALID_ARGUMENT", "payment_id or operation_id is required.");
    }
    if (!res.rowCount) {
      throw new PaymentError("NOT_FOUND", "Payment not found.");
    }
    return mapPayment(res.rows[0]);
  }
}
