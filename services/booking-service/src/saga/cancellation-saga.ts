import type { Logger } from "pino";
import { isAmbiguousGrpcError, type SagaClients } from "../clients/saga-clients.js";
import type { BookingRepository, BookingView, SagaPayload } from "../repository/booking-repository.js";
import { CheckoutSagaError } from "./checkout-saga.js";

export interface CancelResult {
  booking: BookingView;
  replayed: boolean;
  freeCancellation: boolean | null;
  policyReason: string | null;
}

export class CancellationSaga {
  constructor(
    private readonly repo: BookingRepository,
    private readonly clients: SagaClients,
    private readonly logger: Logger,
  ) {}

  async execute(params: {
    bookingId: string;
    userId: string;
    role: string;
    reason?: string;
    correlationId: string;
  }): Promise<CancelResult> {
    const existing = await this.repo.findById(params.bookingId);
    if (!existing) {
      throw new CheckoutSagaError(404, "BOOKING_NOT_FOUND", "Booking not found.");
    }
    if (params.role !== "ADMIN" && existing.userId !== params.userId) {
      throw new CheckoutSagaError(403, "FORBIDDEN", "You do not have access to this booking.");
    }

    const began = await this.repo.beginCancellation(params.bookingId, new Date().toISOString(), params.reason);
    if (began.outcome === "not_found") {
      throw new CheckoutSagaError(404, "BOOKING_NOT_FOUND", "Booking not found.");
    }
    if (began.outcome === "already_cancelled") {
      return { booking: began.booking, replayed: true, freeCancellation: null, policyReason: null };
    }
    if (began.outcome === "conflict") {
      throw new CheckoutSagaError(
        409,
        "INVALID_STATE_TRANSITION",
        `Cannot cancel booking in status ${began.booking.status}.`,
      );
    }

    const { booking, payload } = began;
    const corr = params.correlationId;

    // 1. Check cancellation eligibility and compute refund via Pricing gRPC.
    await this.repo.recordStep(booking.id, "CANCEL_QUOTE", "STARTED");
    let quote;
    try {
      quote = await this.clients.getCancellationAmount(
        {
          hotel_id: booking.hotelId,
          room_type_id: booking.roomTypeId,
          check_in: booking.checkIn,
          total_minor: String(booking.totalMinor ?? 0),
          currency: booking.currency ?? "INR",
          cancellation_free_hours: booking.cancellationFreeHours ?? 24,
          cancel_at: payload.cancelAt!,
        },
        corr,
      );
    } catch (err) {
      await this.repo.recordStep(booking.id, "CANCEL_QUOTE", "FAILED", { error: errMsg(err) });
      await this.repo.revertCancellationToConfirmed(booking.id, payload);
      throw new CheckoutSagaError(502, "CANCELLATION_QUOTE_FAILED", "Could not calculate cancellation refund.");
    }

    const refundableMinor = Number(quote.refundable_minor);
    payload.cancelRefundAmountMinor = refundableMinor;
    await this.repo.updateSagaProgress(booking.id, "CANCEL_QUOTE", payload);
    await this.repo.recordStep(booking.id, "CANCEL_QUOTE", "SUCCEEDED", {
      refundableMinor,
      freeCancellation: quote.free_cancellation,
    });

    // 2. Refund via Payment gRPC when refundable > 0.
    if (refundableMinor > 0 && payload.paymentId) {
      await this.repo.recordStep(booking.id, "CANCEL_REFUND", "STARTED");
      try {
        await this.clients.refundPayment(
          {
            operation_id: payload.cancelRefundOpId!,
            payment_id: payload.paymentId,
            amount_minor: String(refundableMinor),
            reason: payload.cancelReason ?? "Booking cancelled",
          },
          corr,
        );
      } catch (err) {
        if (isAmbiguousGrpcError(err)) {
          await this.repo.recordStep(booking.id, "CANCEL_REFUND", "AMBIGUOUS", { error: errMsg(err) });
          const reconciled = await this.reconcileRefund(booking.id, payload, refundableMinor, corr);
          if (reconciled === "REFUNDED") {
            payload.cancelRefundDone = true;
          } else if (reconciled === "NOT_REFUNDED") {
            await this.repo.revertCancellationToConfirmed(booking.id, payload);
            throw new CheckoutSagaError(504, "REFUND_TIMEOUT", "Refund timed out without completing; booking remains confirmed.");
          } else {
            return {
              booking: (await this.repo.findById(booking.id))!,
              replayed: false,
              freeCancellation: quote.free_cancellation,
              policyReason: quote.reason,
            };
          }
        } else {
          await this.repo.recordStep(booking.id, "CANCEL_REFUND", "FAILED", { error: errMsg(err) });
          await this.repo.revertCancellationToConfirmed(booking.id, payload);
          throw new CheckoutSagaError(422, "REFUND_FAILED", errMsg(err));
        }
      }
      payload.cancelRefundDone = true;
      await this.repo.updateSagaProgress(booking.id, "CANCEL_REFUND", payload);
      await this.repo.recordStep(booking.id, "CANCEL_REFUND", "SUCCEEDED", { refundableMinor });
    }

    // 3. Release inventory via Availability gRPC (forward-recover on failure rather than reverting a refunded booking).
    if (payload.reservationId) {
      await this.repo.recordStep(booking.id, "CANCEL_RELEASE", "STARTED");
      try {
        await this.clients.releaseReservation(
          {
            operation_id: payload.cancelReleaseOpId!,
            reservation_id: payload.reservationId,
            reason: "booking_cancelled",
          },
          corr,
        );
        await this.repo.recordStep(booking.id, "CANCEL_RELEASE", "SUCCEEDED");
      } catch (err) {
        this.logger.error({ err, bookingId: booking.id }, "Release failed after refund; recovery worker will retry");
        await this.repo.recordStep(booking.id, "CANCEL_RELEASE", "AMBIGUOUS", { error: errMsg(err) });
        return {
          booking: (await this.repo.findById(booking.id))!,
          replayed: false,
          freeCancellation: quote.free_cancellation,
          policyReason: quote.reason,
        };
      }
    }

    const cancelled = await this.repo.finalizeBooking({
      bookingId: booking.id,
      status: "CANCELLED",
      sagaStatus: "COMPLETED",
      currentStep: "CANCELLED",
      eventType: "booking.cancelled",
      correlationId: corr,
      refundableMinor,
    });

    return {
      booking: cancelled,
      replayed: false,
      freeCancellation: quote.free_cancellation,
      policyReason: quote.reason,
    };
  }

  private async reconcileRefund(
    bookingId: string,
    payload: SagaPayload,
    expectedRefundMinor: number,
    corr: string,
  ): Promise<"REFUNDED" | "NOT_REFUNDED" | "UNKNOWN"> {
    try {
      const status = await this.clients.getPaymentStatus({ payment_id: payload.paymentId }, corr);
      if (status.status === 5 && Number(status.refunded_minor) >= expectedRefundMinor) {
        await this.repo.recordStep(bookingId, "RECONCILE_REFUND", "SUCCEEDED", { status: "REFUNDED" });
        return "REFUNDED";
      }
      if (status.status === 3 && Number(status.refunded_minor) === 0) {
        await this.repo.recordStep(bookingId, "RECONCILE_REFUND", "SUCCEEDED", { status: "NOT_REFUNDED" });
        return "NOT_REFUNDED";
      }
      return "UNKNOWN";
    } catch (err) {
      this.logger.warn({ err, bookingId }, "Refund status reconciliation failed");
      return "UNKNOWN";
    }
  }
}

function errMsg(err: unknown): string {
  return (err instanceof Error ? err.message : String(err)).slice(0, 300);
}
