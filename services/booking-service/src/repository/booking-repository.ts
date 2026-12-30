import { randomUUID } from "node:crypto";
import { context, propagation } from "@opentelemetry/api";
import type pg from "pg";

export type BookingStatus =
  | "PENDING"
  | "CONFIRMED"
  | "FAILED"
  | "REJECTED"
  | "EXPIRED"
  | "CANCELLATION_PENDING"
  | "CANCELLED";

export interface SagaPayload {
  holdOpId: string;
  authOpId: string;
  confirmOpId: string;
  captureOpId: string;
  releaseOpId: string;
  voidOpId: string;
  cancelRefundOpId?: string;
  cancelReleaseOpId?: string;
  cancelAt?: string;
  cancelRefundAmountMinor?: number;
  cancelRefundDone?: boolean;
  cancelReason?: string;
  reservationId?: string;
  paymentId?: string;
  quoteId?: string;
  totalMinor?: number;
  currency?: string;
}

export interface StaleSagaRecord {
  booking: BookingView;
  sagaType: "CHECKOUT" | "CANCELLATION";
  currentStep: string;
  payload: SagaPayload;
}

export interface BookingView {
  id: string;
  userId: string;
  idempotencyKey: string;
  hotelId: string;
  roomTypeId: string;
  checkIn: string;
  checkOut: string;
  rooms: number;
  adults: number;
  status: BookingStatus;
  hotelSnapshot: Record<string, unknown> | null;
  priceSnapshot: Record<string, unknown> | null;
  quoteId: string | null;
  reservationId: string | null;
  paymentId: string | null;
  totalMinor: number | null;
  currency: string | null;
  cancellationFreeHours: number | null;
  refundableMinor: number | null;
  failureCode: string | null;
  failureReason: string | null;
  createdAt: string;
  updatedAt: string;
}

function fmtDate(value: unknown): string {
  return value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10);
}

function mapBooking(row: Record<string, unknown>): BookingView {
  return {
    id: row.id as string,
    userId: row.user_id as string,
    idempotencyKey: row.idempotency_key as string,
    hotelId: row.hotel_id as string,
    roomTypeId: row.room_type_id as string,
    checkIn: fmtDate(row.check_in),
    checkOut: fmtDate(row.check_out),
    rooms: row.rooms as number,
    adults: row.adults as number,
    status: row.status as BookingStatus,
    hotelSnapshot: (row.hotel_snapshot as Record<string, unknown> | null) ?? null,
    priceSnapshot: (row.price_snapshot as Record<string, unknown> | null) ?? null,
    quoteId: (row.quote_id as string | null) ?? null,
    reservationId: (row.reservation_id as string | null) ?? null,
    paymentId: (row.payment_id as string | null) ?? null,
    totalMinor: row.total_minor !== null ? Number(row.total_minor) : null,
    currency: row.currency ? String(row.currency).trim() : null,
    cancellationFreeHours: (row.cancellation_free_hours as number | null) ?? null,
    refundableMinor: row.refundable_minor !== null ? Number(row.refundable_minor) : null,
    failureCode: (row.failure_code as string | null) ?? null,
    failureReason: (row.failure_reason as string | null) ?? null,
    createdAt: (row.created_at as Date).toISOString(),
    updatedAt: (row.updated_at as Date).toISOString(),
  };
}

async function insertOutbox(
  client: pg.PoolClient,
  eventType: string,
  correlationId: string,
  booking: BookingView,
): Promise<void> {
  const eventId = randomUUID();
  const hotel = booking.hotelSnapshot as { hotelName?: string; roomTypeName?: string } | null;
  const traceCarrier: Record<string, string> = {};
  propagation.inject(context.active(), traceCarrier);
  const envelope = {
    eventId,
    eventType,
    eventVersion: 1,
    occurredAt: new Date().toISOString(),
    producer: "booking-service",
    correlationId,
    traceparent: traceCarrier.traceparent ?? null,
    data: {
      bookingId: booking.id,
      userId: booking.userId,
      hotelId: booking.hotelId,
      hotelName: hotel?.hotelName ?? "",
      roomTypeId: booking.roomTypeId,
      roomTypeName: hotel?.roomTypeName ?? "",
      checkIn: booking.checkIn,
      checkOut: booking.checkOut,
      rooms: booking.rooms,
      totalMinor: booking.totalMinor ?? 0,
      currency: booking.currency ?? "INR",
      refundableMinor: booking.refundableMinor ?? 0,
      status: booking.status,
      failureCode: booking.failureCode,
      failureReason: booking.failureReason,
    },
  };
  await client.query(
    `INSERT INTO outbox_events (id, event_type, event_version, routing_key, correlation_id, payload)
     VALUES ($1, $2, 1, $2, $3, $4::jsonb)`,
    [eventId, eventType, correlationId, JSON.stringify(envelope)],
  );
}

export class BookingRepository {
  constructor(private readonly pool: pg.Pool) {}

  async ping(): Promise<void> {
    await this.pool.query("SELECT 1");
  }

  async findByIdempotencyKey(key: string): Promise<BookingView | null> {
    const res = await this.pool.query("SELECT * FROM bookings WHERE idempotency_key = $1", [key]);
    return res.rowCount ? mapBooking(res.rows[0]) : null;
  }

  async findById(id: string): Promise<BookingView | null> {
    const res = await this.pool.query("SELECT * FROM bookings WHERE id = $1", [id]);
    return res.rowCount ? mapBooking(res.rows[0]) : null;
  }

  async listByUser(userId: string): Promise<BookingView[]> {
    const res = await this.pool.query(
      "SELECT * FROM bookings WHERE user_id = $1 ORDER BY created_at DESC LIMIT 50",
      [userId],
    );
    return res.rows.map(mapBooking);
  }

  async createPendingBooking(params: {
    id: string;
    userId: string;
    idempotencyKey: string;
    hotelId: string;
    roomTypeId: string;
    checkIn: string;
    checkOut: string;
    rooms: number;
    adults: number;
    sagaPayload: SagaPayload;
    correlationId: string;
  }): Promise<{ created: true; booking: BookingView } | { created: false; booking: BookingView }> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const inserted = await client.query(
        `INSERT INTO bookings (
          id, user_id, idempotency_key, hotel_id, room_type_id, check_in, check_out, rooms, adults, status
        ) VALUES ($1,$2,$3,$4,$5,$6::date,$7::date,$8,$9,'PENDING')
        ON CONFLICT (idempotency_key) DO NOTHING
        RETURNING *`,
        [
          params.id, params.userId, params.idempotencyKey, params.hotelId, params.roomTypeId,
          params.checkIn, params.checkOut, params.rooms, params.adults,
        ],
      );
      if (!inserted.rowCount) {
        const existing = await client.query("SELECT * FROM bookings WHERE idempotency_key = $1", [params.idempotencyKey]);
        await client.query("COMMIT");
        return { created: false, booking: mapBooking(existing.rows[0]) };
      }

      const booking = mapBooking(inserted.rows[0]);
      await client.query(
        `INSERT INTO saga_instances (booking_id, saga_type, current_step, status, payload)
         VALUES ($1, 'CHECKOUT', 'INIT', 'IN_PROGRESS', $2::jsonb)`,
        [booking.id, JSON.stringify(params.sagaPayload)],
      );
      await insertOutbox(client, "booking.created", params.correlationId, booking);
      await client.query("COMMIT");
      return { created: true, booking };
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async recordStep(
    bookingId: string,
    stepName: string,
    status: "STARTED" | "SUCCEEDED" | "FAILED" | "COMPENSATED" | "AMBIGUOUS",
    details?: Record<string, unknown>,
  ): Promise<void> {
    await this.pool.query(
      `INSERT INTO saga_steps (id, booking_id, step_name, status, details)
       VALUES ($1, $2, $3, $4, $5::jsonb)`,
      [randomUUID(), bookingId, stepName, status, details ? JSON.stringify(details) : null],
    );
  }

  async updateSagaProgress(
    bookingId: string,
    currentStep: string,
    payload: SagaPayload,
    bookingFields?: Partial<{
      hotelSnapshot: Record<string, unknown>;
      priceSnapshot: Record<string, unknown>;
      quoteId: string;
      reservationId: string;
      paymentId: string;
      totalMinor: number;
      currency: string;
      cancellationFreeHours: number;
    }>,
  ): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        "UPDATE saga_instances SET current_step = $2, payload = $3::jsonb, updated_at = NOW() WHERE booking_id = $1",
        [bookingId, currentStep, JSON.stringify(payload)],
      );
      if (bookingFields) {
        await client.query(
          `UPDATE bookings SET
            hotel_snapshot = COALESCE($2::jsonb, hotel_snapshot),
            price_snapshot = COALESCE($3::jsonb, price_snapshot),
            quote_id = COALESCE($4, quote_id),
            reservation_id = COALESCE($5, reservation_id),
            payment_id = COALESCE($6, payment_id),
            total_minor = COALESCE($7, total_minor),
            currency = COALESCE($8, currency),
            cancellation_free_hours = COALESCE($9, cancellation_free_hours),
            updated_at = NOW()
          WHERE id = $1`,
          [
            bookingId,
            bookingFields.hotelSnapshot ? JSON.stringify(bookingFields.hotelSnapshot) : null,
            bookingFields.priceSnapshot ? JSON.stringify(bookingFields.priceSnapshot) : null,
            bookingFields.quoteId ?? null,
            bookingFields.reservationId ?? null,
            bookingFields.paymentId ?? null,
            bookingFields.totalMinor ?? null,
            bookingFields.currency ?? null,
            bookingFields.cancellationFreeHours ?? null,
          ],
        );
      }
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async finalizeBooking(params: {
    bookingId: string;
    status: "CONFIRMED" | "FAILED" | "REJECTED" | "EXPIRED" | "CANCELLED";
    sagaStatus: "COMPLETED" | "COMPENSATED" | "FAILED";
    currentStep: string;
    eventType: "booking.confirmed" | "booking.failed" | "booking.cancelled";
    correlationId: string;
    failureCode?: string;
    failureReason?: string;
    refundableMinor?: number;
  }): Promise<BookingView> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const res = await client.query(
        `UPDATE bookings SET
          status = $2,
          failure_code = $3,
          failure_reason = $4,
          refundable_minor = COALESCE($5, refundable_minor),
          updated_at = NOW()
        WHERE id = $1
        RETURNING *`,
        [params.bookingId, params.status, params.failureCode ?? null, params.failureReason ?? null, params.refundableMinor ?? null],
      );
      await client.query(
        "UPDATE saga_instances SET current_step = $2, status = $3, updated_at = NOW() WHERE booking_id = $1",
        [params.bookingId, params.currentStep, params.sagaStatus],
      );
      const view = mapBooking(res.rows[0]);
      await insertOutbox(client, params.eventType, params.correlationId, view);
      await client.query("COMMIT");
      return view;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async getSagaSteps(bookingId: string) {
    const res = await this.pool.query(
      "SELECT step_name, status, details, created_at FROM saga_steps WHERE booking_id = $1 ORDER BY created_at ASC",
      [bookingId],
    );
    return res.rows.map((r) => ({
      stepName: r.step_name as string,
      status: r.status as string,
      details: r.details ?? null,
      createdAt: (r.created_at as Date).toISOString(),
    }));
  }

  async beginCancellation(
    bookingId: string,
    cancelAt: string,
    reason?: string,
  ): Promise<
    | { outcome: "started"; booking: BookingView; payload: SagaPayload }
    | { outcome: "already_cancelled"; booking: BookingView }
    | { outcome: "not_found" }
    | { outcome: "conflict"; booking: BookingView }
  > {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const bRes = await client.query("SELECT * FROM bookings WHERE id = $1 FOR UPDATE", [bookingId]);
      if (!bRes.rowCount) {
        await client.query("COMMIT");
        return { outcome: "not_found" };
      }
      const booking = mapBooking(bRes.rows[0]);
      if (booking.status === "CANCELLED") {
        await client.query("COMMIT");
        return { outcome: "already_cancelled", booking };
      }
      if (booking.status !== "CONFIRMED") {
        await client.query("COMMIT");
        return { outcome: "conflict", booking };
      }

      const sRes = await client.query("SELECT payload FROM saga_instances WHERE booking_id = $1 FOR UPDATE", [bookingId]);
      const existingPayload = (sRes.rows[0]?.payload as SagaPayload | undefined) ?? {
        holdOpId: `hold-${bookingId}`,
        authOpId: `auth-${bookingId}`,
        confirmOpId: `confirm-${bookingId}`,
        captureOpId: `capture-${bookingId}`,
        releaseOpId: `release-${bookingId}`,
        voidOpId: `void-${bookingId}`,
      };
      const payload: SagaPayload = {
        ...existingPayload,
        cancelRefundOpId: existingPayload.cancelRefundOpId ?? `cancel-refund-${bookingId}`,
        cancelReleaseOpId: existingPayload.cancelReleaseOpId ?? `cancel-release-${bookingId}`,
        cancelAt,
        cancelReason: reason ?? "Guest requested cancellation.",
        reservationId: booking.reservationId ?? existingPayload.reservationId,
        paymentId: booking.paymentId ?? existingPayload.paymentId,
        totalMinor: booking.totalMinor ?? existingPayload.totalMinor,
        currency: booking.currency ?? existingPayload.currency,
      };

      const upd = await client.query(
        "UPDATE bookings SET status = 'CANCELLATION_PENDING', updated_at = NOW() WHERE id = $1 RETURNING *",
        [bookingId],
      );
      await client.query(
        `UPDATE saga_instances
         SET saga_type = 'CANCELLATION', current_step = 'CANCEL_INIT', status = 'IN_PROGRESS',
             payload = $2::jsonb, updated_at = NOW()
         WHERE booking_id = $1`,
        [bookingId, JSON.stringify(payload)],
      );
      await client.query("COMMIT");
      return { outcome: "started", booking: mapBooking(upd.rows[0]), payload };
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async revertCancellationToConfirmed(bookingId: string, payload: SagaPayload): Promise<BookingView> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const res = await client.query(
        "UPDATE bookings SET status = 'CONFIRMED', updated_at = NOW() WHERE id = $1 RETURNING *",
        [bookingId],
      );
      await client.query(
        `UPDATE saga_instances
         SET saga_type = 'CHECKOUT', current_step = 'COMPLETED', status = 'COMPLETED',
             payload = $2::jsonb, updated_at = NOW()
         WHERE booking_id = $1`,
        [bookingId, JSON.stringify(payload)],
      );
      await client.query("COMMIT");
      return mapBooking(res.rows[0]);
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async claimStaleSagas(staleSeconds: number, limit = 10): Promise<StaleSagaRecord[]> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const res = await client.query(
        `SELECT s.booking_id, s.saga_type, s.current_step, s.payload
         FROM saga_instances s
         WHERE s.status = 'IN_PROGRESS'
           AND s.updated_at <= NOW() - ($1 || ' seconds')::interval
         ORDER BY s.updated_at ASC
         LIMIT $2
         FOR UPDATE SKIP LOCKED`,
        [staleSeconds, limit],
      );
      if (!res.rowCount) {
        await client.query("COMMIT");
        return [];
      }

      const records: StaleSagaRecord[] = [];
      for (const row of res.rows) {
        // Bump updated_at as a soft lease so parallel replicas do not claim the same Saga.
        await client.query("UPDATE saga_instances SET updated_at = NOW() WHERE booking_id = $1", [row.booking_id]);
        const bRes = await client.query("SELECT * FROM bookings WHERE id = $1", [row.booking_id]);
        if (!bRes.rowCount) continue;
        records.push({
          booking: mapBooking(bRes.rows[0]),
          sagaType: row.saga_type as "CHECKOUT" | "CANCELLATION",
          currentStep: row.current_step as string,
          payload: row.payload as SagaPayload,
        });
      }
      await client.query("COMMIT");
      return records;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }
}
