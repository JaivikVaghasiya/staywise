import type { Logger } from "pino";
import type { SagaClients } from "../clients/saga-clients.js";
import type { BookingRepository, StaleSagaRecord } from "../repository/booking-repository.js";

export class SagaRecoveryWorker {
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    private readonly repo: BookingRepository,
    private readonly clients: SagaClients,
    private readonly pollIntervalMs: number,
    private readonly staleSeconds: number,
    private readonly logger: Logger,
  ) {}

  start(): void {
    this.timer = setInterval(() => void this.tick(), this.pollIntervalMs);
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async tick(): Promise<number> {
    if (this.running) return 0;
    this.running = true;
    let processed = 0;
    try {
      const stale = await this.repo.claimStaleSagas(this.staleSeconds, 10);
      for (const record of stale) {
        try {
          if (record.sagaType === "CHECKOUT") {
            await this.recoverCheckout(record);
          } else {
            await this.recoverCancellation(record);
          }
          processed += 1;
        } catch (err) {
          this.logger.warn(
            { err, bookingId: record.booking.id, sagaType: record.sagaType },
            "Saga recovery attempt failed; will retry on next poll",
          );
        }
      }
    } catch (err) {
      this.logger.warn({ err }, "Saga recovery poll failed");
    } finally {
      this.running = false;
    }
    return processed;
  }

  private async recoverCheckout(record: StaleSagaRecord): Promise<void> {
    const { booking, payload } = record;
    const corr = `recover-checkout-${booking.id}`;
    await this.repo.recordStep(booking.id, "RECOVERY_CHECKOUT", "STARTED", { previousStep: record.currentStep });

    let paymentStatus: number | null = null;
    if (payload.paymentId) {
      const p = await this.clients.getPaymentStatus({ payment_id: payload.paymentId }, corr);
      paymentStatus = p.status;
    } else if (payload.authOpId) {
      try {
        const p = await this.clients.getPaymentStatus({ operation_id: payload.authOpId }, corr);
        paymentStatus = p.status;
        payload.paymentId = p.payment_id;
      } catch {
        paymentStatus = null;
      }
    }

    // PaymentStatus: 2=AUTHORIZED, 3=CAPTURED
    if (paymentStatus === 3) {
      if (payload.reservationId) {
        const r = await this.clients.getReservationStatus({ reservation_id: payload.reservationId }, corr);
        if (r.status === 1) {
          await this.clients.confirmHold({ operation_id: payload.confirmOpId, reservation_id: payload.reservationId }, corr);
        }
      }
      await this.repo.recordStep(booking.id, "RECOVERY_CHECKOUT", "SUCCEEDED", { outcome: "CONFIRMED" });
      await this.repo.finalizeBooking({
        bookingId: booking.id,
        status: "CONFIRMED",
        sagaStatus: "COMPLETED",
        currentStep: "RECOVERED_CONFIRMED",
        eventType: "booking.confirmed",
        correlationId: corr,
      });
      this.logger.info({ bookingId: booking.id }, "Recovered mid-flight checkout as CONFIRMED");
      return;
    }

    if (paymentStatus === 2 && payload.paymentId) {
      await this.clients.voidAuthorization(
        { operation_id: payload.voidOpId, payment_id: payload.paymentId, reason: "saga_recovery_compensation" },
        corr,
      );
    }

    let reservationId = payload.reservationId;
    if (!reservationId && payload.holdOpId) {
      try {
        const r = await this.clients.getReservationStatus({ operation_id: payload.holdOpId }, corr);
        reservationId = r.reservation_id;
      } catch {
        reservationId = undefined;
      }
    }
    if (reservationId) {
      await this.clients.releaseReservation(
        { operation_id: payload.releaseOpId, reservation_id: reservationId, reason: "saga_recovery_compensation" },
        corr,
      );
    }

    await this.repo.recordStep(booking.id, "RECOVERY_CHECKOUT", "COMPENSATED", {
      outcome: "FAILED",
      paymentStatus,
    });
    await this.repo.finalizeBooking({
      bookingId: booking.id,
      status: "FAILED",
      sagaStatus: "COMPENSATED",
      currentStep: "RECOVERED_FAILED",
      eventType: "booking.failed",
      correlationId: corr,
      failureCode: "SAGA_RECOVERED_FAILED",
      failureReason: "Incomplete checkout was safely compensated by recovery worker.",
    });
    this.logger.info({ bookingId: booking.id }, "Recovered incomplete checkout as FAILED (compensated)");
  }

  private async recoverCancellation(record: StaleSagaRecord): Promise<void> {
    const { booking, payload } = record;
    const corr = `recover-cancel-${booking.id}`;
    await this.repo.recordStep(booking.id, "RECOVERY_CANCELLATION", "STARTED", { previousStep: record.currentStep });

    const refundAmount = payload.cancelRefundAmountMinor;
    let refundDone = Boolean(payload.cancelRefundDone) || refundAmount === 0;

    if (!refundDone && payload.paymentId) {
      const p = await this.clients.getPaymentStatus({ payment_id: payload.paymentId }, corr);
      // PaymentStatus: 5=REFUNDED, 3=CAPTURED
      if (p.status === 5) {
        refundDone = true;
      } else if (refundAmount !== undefined && refundAmount > 0 && p.status === 3) {
        await this.clients.refundPayment(
          {
            operation_id: payload.cancelRefundOpId ?? `cancel-refund-${booking.id}`,
            payment_id: payload.paymentId,
            amount_minor: String(refundAmount),
            reason: payload.cancelReason ?? "saga_recovery_refund",
          },
          corr,
        );
        refundDone = true;
      } else {
        await this.repo.revertCancellationToConfirmed(booking.id, payload);
        await this.repo.recordStep(booking.id, "RECOVERY_CANCELLATION", "COMPENSATED", { outcome: "REVERTED_CONFIRMED" });
        return;
      }
    }

    if (payload.reservationId) {
      await this.clients.releaseReservation(
        {
          operation_id: payload.cancelReleaseOpId ?? `cancel-release-${booking.id}`,
          reservation_id: payload.reservationId,
          reason: "saga_recovery_cancellation",
        },
        corr,
      );
    }

    await this.repo.recordStep(booking.id, "RECOVERY_CANCELLATION", "SUCCEEDED", { outcome: "CANCELLED" });
    await this.repo.finalizeBooking({
      bookingId: booking.id,
      status: "CANCELLED",
      sagaStatus: "COMPLETED",
      currentStep: "RECOVERED_CANCELLED",
      eventType: "booking.cancelled",
      correlationId: corr,
      refundableMinor: refundAmount ?? 0,
    });
    this.logger.info({ bookingId: booking.id }, "Recovered incomplete cancellation as CANCELLED");
  }
}
