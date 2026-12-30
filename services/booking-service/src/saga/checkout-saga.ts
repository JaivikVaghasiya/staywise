import { randomUUID } from "node:crypto";
import type { Logger } from "pino";
import { isAmbiguousGrpcError, type SagaClients } from "../clients/saga-clients.js";
import type { Config } from "../config.js";
import type { BookingRepository, BookingView, SagaPayload } from "../repository/booking-repository.js";

export interface CheckoutInput {
  userId: string;
  idempotencyKey: string;
  hotelId: string;
  roomTypeId: string;
  checkIn: string;
  checkOut: string;
  rooms: number;
  adults: number;
  paymentToken: string;
  correlationId: string;
}

export class CheckoutSagaError extends Error {
  constructor(public readonly statusCode: number, public readonly code: string, message: string) {
    super(message);
    this.name = "CheckoutSagaError";
  }
}

export class CheckoutSaga {
  constructor(
    private readonly repo: BookingRepository,
    private readonly clients: SagaClients,
    private readonly config: Config,
    private readonly logger: Logger,
  ) {}

  async execute(input: CheckoutInput): Promise<{ booking: BookingView; replayed: boolean }> {
    const bookingId = randomUUID();
    const sagaPayload: SagaPayload = {
      holdOpId: `hold-${bookingId}`,
      authOpId: `auth-${bookingId}`,
      confirmOpId: `confirm-${bookingId}`,
      captureOpId: `capture-${bookingId}`,
      releaseOpId: `release-${bookingId}`,
      voidOpId: `void-${bookingId}`,
    };

    const created = await this.repo.createPendingBooking({
      id: bookingId,
      userId: input.userId,
      idempotencyKey: input.idempotencyKey,
      hotelId: input.hotelId,
      roomTypeId: input.roomTypeId,
      checkIn: input.checkIn,
      checkOut: input.checkOut,
      rooms: input.rooms,
      adults: input.adults,
      sagaPayload,
      correlationId: input.correlationId,
    });

    if (!created.created) {
      if (created.booking.userId !== input.userId) {
        throw new CheckoutSagaError(409, "IDEMPOTENCY_KEY_CONFLICT", "Idempotency-Key already used by another user.");
      }
      return { booking: created.booking, replayed: true };
    }

    const corr = input.correlationId;

    // 1. Validate hotel & room type via Catalog REST and capture immutable snapshot.
    await this.repo.recordStep(bookingId, "CATALOG_SNAPSHOT", "STARTED");
    let snapshot;
    try {
      snapshot = await this.clients.getCatalogSnapshot(input.hotelId, input.roomTypeId, corr);
    } catch (err) {
      await this.repo.recordStep(bookingId, "CATALOG_SNAPSHOT", "FAILED", { error: errMsg(err) });
      const b = await this.repo.finalizeBooking({
        bookingId,
        status: "FAILED",
        sagaStatus: "FAILED",
        currentStep: "CATALOG_SNAPSHOT",
        eventType: "booking.failed",
        correlationId: corr,
        failureCode: "CATALOG_UNAVAILABLE",
        failureReason: "Could not verify hotel and room type.",
      });
      return { booking: b, replayed: false };
    }
    if (!snapshot || !snapshot.bookable) {
      await this.repo.recordStep(bookingId, "CATALOG_SNAPSHOT", "FAILED", { bookable: false });
      const b = await this.repo.finalizeBooking({
        bookingId,
        status: "REJECTED",
        sagaStatus: "FAILED",
        currentStep: "CATALOG_SNAPSHOT",
        eventType: "booking.failed",
        correlationId: corr,
        failureCode: "ROOM_NOT_BOOKABLE",
        failureReason: "Selected hotel or room type is invalid or not published/active.",
      });
      return { booking: b, replayed: false };
    }
    if (snapshot.maxAdults * input.rooms < input.adults) {
      await this.repo.recordStep(bookingId, "CATALOG_SNAPSHOT", "FAILED", { reason: "capacity_exceeded" });
      const b = await this.repo.finalizeBooking({
        bookingId,
        status: "REJECTED",
        sagaStatus: "FAILED",
        currentStep: "CATALOG_SNAPSHOT",
        eventType: "booking.failed",
        correlationId: corr,
        failureCode: "CAPACITY_EXCEEDED",
        failureReason: "Requested rooms cannot accommodate the number of adults.",
      });
      return { booking: b, replayed: false };
    }
    await this.repo.updateSagaProgress(bookingId, "CATALOG_SNAPSHOT", sagaPayload, {
      hotelSnapshot: snapshot as unknown as Record<string, unknown>,
      cancellationFreeHours: snapshot.cancellationFreeHours,
    });
    await this.repo.recordStep(bookingId, "CATALOG_SNAPSHOT", "SUCCEEDED");

    // 2. Fetch authoritative quote via Pricing gRPC.
    await this.repo.recordStep(bookingId, "PRICING_QUOTE", "STARTED");
    let quote;
    try {
      quote = await this.clients.getQuote(
        {
          hotel_id: input.hotelId,
          room_type_id: input.roomTypeId,
          check_in: input.checkIn,
          check_out: input.checkOut,
          rooms: input.rooms,
        },
        corr,
      );
      if (new Date(quote.expires_at).getTime() <= Date.now()) {
        throw new Error("Quote already expired.");
      }
    } catch (err) {
      await this.repo.recordStep(bookingId, "PRICING_QUOTE", "FAILED", { error: errMsg(err) });
      const b = await this.repo.finalizeBooking({
        bookingId,
        status: "FAILED",
        sagaStatus: "FAILED",
        currentStep: "PRICING_QUOTE",
        eventType: "booking.failed",
        correlationId: corr,
        failureCode: "QUOTE_FAILED",
        failureReason: errMsg(err),
      });
      return { booking: b, replayed: false };
    }

    const totalMinor = Number(quote.total_minor);
    sagaPayload.quoteId = quote.quote_id;
    sagaPayload.totalMinor = totalMinor;
    sagaPayload.currency = quote.currency;
    await this.repo.updateSagaProgress(bookingId, "PRICING_QUOTE", sagaPayload, {
      quoteId: quote.quote_id,
      priceSnapshot: quote as unknown as Record<string, unknown>,
      totalMinor,
      currency: quote.currency,
    });
    await this.repo.recordStep(bookingId, "PRICING_QUOTE", "SUCCEEDED", { quoteId: quote.quote_id, totalMinor });

    // 3. Place atomic multi-night hold via Availability gRPC.
    await this.repo.recordStep(bookingId, "HOLD_ROOMS", "STARTED");
    let hold;
    try {
      hold = await this.clients.holdRooms(
        {
          operation_id: sagaPayload.holdOpId,
          booking_id: bookingId,
          hotel_id: input.hotelId,
          room_type_id: input.roomTypeId,
          check_in: input.checkIn,
          check_out: input.checkOut,
          quantity: input.rooms,
          ttl_seconds: this.config.HOLD_TTL_SECONDS,
        },
        corr,
      );
    } catch (err) {
      await this.repo.recordStep(bookingId, "HOLD_ROOMS", "FAILED", { error: errMsg(err) });
      const b = await this.repo.finalizeBooking({
        bookingId,
        status: "FAILED",
        sagaStatus: "FAILED",
        currentStep: "HOLD_ROOMS",
        eventType: "booking.failed",
        correlationId: corr,
        failureCode: "INSUFFICIENT_INVENTORY",
        failureReason: errMsg(err),
      });
      return { booking: b, replayed: false };
    }

    sagaPayload.reservationId = hold.reservation_id;
    await this.repo.updateSagaProgress(bookingId, "HOLD_ROOMS", sagaPayload, { reservationId: hold.reservation_id });
    await this.repo.recordStep(bookingId, "HOLD_ROOMS", "SUCCEEDED", { reservationId: hold.reservation_id });

    // 4. Authorize mock payment via Payment gRPC.
    await this.repo.recordStep(bookingId, "AUTHORIZE_PAYMENT", "STARTED");
    let auth;
    try {
      auth = await this.clients.authorizePayment(
        {
          operation_id: sagaPayload.authOpId,
          booking_id: bookingId,
          amount_minor: String(totalMinor),
          currency: quote.currency,
          payment_token: input.paymentToken,
        },
        corr,
      );
    } catch (err) {
      await this.repo.recordStep(bookingId, "AUTHORIZE_PAYMENT", "FAILED", { error: errMsg(err) });
      await this.safeReleaseHold(bookingId, sagaPayload, corr, "payment_authorization_failed");
      const b = await this.repo.finalizeBooking({
        bookingId,
        status: "FAILED",
        sagaStatus: "COMPENSATED",
        currentStep: "AUTHORIZE_PAYMENT",
        eventType: "booking.failed",
        correlationId: corr,
        failureCode: "PAYMENT_AUTH_FAILED",
        failureReason: errMsg(err),
      });
      return { booking: b, replayed: false };
    }

    sagaPayload.paymentId = auth.payment_id;
    await this.repo.updateSagaProgress(bookingId, "AUTHORIZE_PAYMENT", sagaPayload, { paymentId: auth.payment_id });
    await this.repo.recordStep(bookingId, "AUTHORIZE_PAYMENT", "SUCCEEDED", { paymentId: auth.payment_id });

    // 5. Confirm room hold via Availability gRPC.
    await this.repo.recordStep(bookingId, "CONFIRM_HOLD", "STARTED");
    try {
      await this.clients.confirmHold(
        { operation_id: sagaPayload.confirmOpId, reservation_id: hold.reservation_id },
        corr,
      );
    } catch (err) {
      await this.repo.recordStep(bookingId, "CONFIRM_HOLD", "FAILED", { error: errMsg(err) });
      await this.safeReleaseHold(bookingId, sagaPayload, corr, "confirm_hold_failed");
      await this.safeVoidPayment(bookingId, sagaPayload, corr, "confirm_hold_failed");
      const b = await this.repo.finalizeBooking({
        bookingId,
        status: "FAILED",
        sagaStatus: "COMPENSATED",
        currentStep: "CONFIRM_HOLD",
        eventType: "booking.failed",
        correlationId: corr,
        failureCode: "INVENTORY_CONFIRM_FAILED",
        failureReason: errMsg(err),
      });
      return { booking: b, replayed: false };
    }
    await this.repo.recordStep(bookingId, "CONFIRM_HOLD", "SUCCEEDED");

    // 6. Capture payment via Payment gRPC (reconcile on ambiguous timeout!).
    await this.repo.recordStep(bookingId, "CAPTURE_PAYMENT", "STARTED");
    try {
      await this.clients.capturePayment(
        { operation_id: sagaPayload.captureOpId, payment_id: auth.payment_id },
        corr,
      );
    } catch (err) {
      if (isAmbiguousGrpcError(err)) {
        await this.repo.recordStep(bookingId, "CAPTURE_PAYMENT", "AMBIGUOUS", { error: errMsg(err) });
        const reconciled = await this.reconcileCapture(bookingId, sagaPayload, corr);
        if (reconciled === "CAPTURED") {
          const b = await this.repo.finalizeBooking({
            bookingId,
            status: "CONFIRMED",
            sagaStatus: "COMPLETED",
            currentStep: "CAPTURE_PAYMENT_RECONCILED",
            eventType: "booking.confirmed",
            correlationId: corr,
          });
          return { booking: b, replayed: false };
        }
        if (reconciled === "AUTHORIZED") {
          await this.safeReleaseHold(bookingId, sagaPayload, corr, "capture_timeout_not_captured");
          await this.safeVoidPayment(bookingId, sagaPayload, corr, "capture_timeout_not_captured");
          const b = await this.repo.finalizeBooking({
            bookingId,
            status: "FAILED",
            sagaStatus: "COMPENSATED",
            currentStep: "CAPTURE_PAYMENT_RECONCILED",
            eventType: "booking.failed",
            correlationId: corr,
            failureCode: "PAYMENT_CAPTURE_TIMEOUT",
            failureReason: "Payment was not captured; reservation released and authorization voided.",
          });
          return { booking: b, replayed: false };
        }
        // Still unknown: leave PENDING for recovery worker instead of unsafe compensation.
        const pending = (await this.repo.findById(bookingId))!;
        return { booking: pending, replayed: false };
      }

      await this.repo.recordStep(bookingId, "CAPTURE_PAYMENT", "FAILED", { error: errMsg(err) });
      await this.safeReleaseHold(bookingId, sagaPayload, corr, "payment_capture_failed");
      await this.safeVoidPayment(bookingId, sagaPayload, corr, "payment_capture_failed");
      const b = await this.repo.finalizeBooking({
        bookingId,
        status: "FAILED",
        sagaStatus: "COMPENSATED",
        currentStep: "CAPTURE_PAYMENT",
        eventType: "booking.failed",
        correlationId: corr,
        failureCode: "PAYMENT_CAPTURE_FAILED",
        failureReason: errMsg(err),
      });
      return { booking: b, replayed: false };
    }

    await this.repo.recordStep(bookingId, "CAPTURE_PAYMENT", "SUCCEEDED");
    const confirmed = await this.repo.finalizeBooking({
      bookingId,
      status: "CONFIRMED",
      sagaStatus: "COMPLETED",
      currentStep: "COMPLETED",
      eventType: "booking.confirmed",
      correlationId: corr,
    });
    return { booking: confirmed, replayed: false };
  }

  private async reconcileCapture(
    bookingId: string,
    payload: SagaPayload,
    corr: string,
  ): Promise<"CAPTURED" | "AUTHORIZED" | "UNKNOWN"> {
    try {
      const status = await this.clients.getPaymentStatus({ payment_id: payload.paymentId }, corr);
      // PaymentStatus enum: 2=AUTHORIZED, 3=CAPTURED
      if (status.status === 3) {
        await this.repo.recordStep(bookingId, "RECONCILE_PAYMENT", "SUCCEEDED", { status: "CAPTURED" });
        return "CAPTURED";
      }
      if (status.status === 2) {
        await this.repo.recordStep(bookingId, "RECONCILE_PAYMENT", "SUCCEEDED", { status: "AUTHORIZED" });
        return "AUTHORIZED";
      }
      return "UNKNOWN";
    } catch (err) {
      this.logger.warn({ err, bookingId }, "Payment status reconciliation failed; leaving PENDING");
      await this.repo.recordStep(bookingId, "RECONCILE_PAYMENT", "AMBIGUOUS", { error: errMsg(err) });
      return "UNKNOWN";
    }
  }

  private async safeReleaseHold(bookingId: string, payload: SagaPayload, corr: string, reason: string): Promise<void> {
    if (!payload.reservationId) return;
    try {
      await this.clients.releaseReservation(
        { operation_id: payload.releaseOpId, reservation_id: payload.reservationId, reason },
        corr,
      );
      await this.repo.recordStep(bookingId, "RELEASE_HOLD", "COMPENSATED", { reason });
    } catch (err) {
      this.logger.error({ err, bookingId }, "Failed to release inventory hold during compensation");
      await this.repo.recordStep(bookingId, "RELEASE_HOLD", "FAILED", { error: errMsg(err) });
    }
  }

  private async safeVoidPayment(bookingId: string, payload: SagaPayload, corr: string, reason: string): Promise<void> {
    if (!payload.paymentId) return;
    try {
      await this.clients.voidAuthorization(
        { operation_id: payload.voidOpId, payment_id: payload.paymentId, reason },
        corr,
      );
      await this.repo.recordStep(bookingId, "VOID_PAYMENT", "COMPENSATED", { reason });
    } catch (err) {
      this.logger.error({ err, bookingId }, "Failed to void payment authorization during compensation");
      await this.repo.recordStep(bookingId, "VOID_PAYMENT", "FAILED", { error: errMsg(err) });
    }
  }
}

function errMsg(err: unknown): string {
  return (err instanceof Error ? err.message : String(err)).slice(0, 300);
}
