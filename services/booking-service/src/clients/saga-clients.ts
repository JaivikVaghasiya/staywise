import * as grpc from "@grpc/grpc-js";
import protoLoader from "@grpc/proto-loader";
import type { Config } from "../config.js";

const LOADER_OPTS: protoLoader.Options = {
  keepCase: true,
  longs: String,
  enums: Number,
  defaults: true,
  oneofs: true,
};

export interface CatalogSnapshot {
  hotelId: string;
  hotelName: string;
  city: string;
  country: string;
  addressLine: string;
  hotelStatus: string;
  roomTypeId: string;
  roomTypeName: string;
  maxAdults: number;
  maxChildren: number;
  roomTypeStatus: string;
  cancellationFreeHours: number;
  bookable: boolean;
}

export interface QuoteResult {
  quote_id: string;
  currency: string;
  nightly_prices: Array<{ stay_date: string; amount_minor: string; seasonal_override: boolean }>;
  subtotal_minor: string;
  discount_minor: string;
  tax_minor: string;
  fee_minor: string;
  total_minor: string;
  expires_at: string;
}

export interface ReservationResult {
  reservation_id: string;
  status: number; // 1=HELD, 2=CONFIRMED, 3=RELEASED, 4=EXPIRED
  expires_at: string;
}

export interface PaymentResult {
  payment_id: string;
  status: number; // 2=AUTHORIZED, 3=CAPTURED, 4=VOIDED, 5=REFUNDED, 6=FAILED
  provider_ref: string;
  failure_reason: string;
  refunded_minor: string;
}

export function isAmbiguousGrpcError(err: unknown): boolean {
  const code = (err as { code?: number })?.code;
  return code === grpc.status.DEADLINE_EXCEEDED || code === grpc.status.UNAVAILABLE || code === grpc.status.UNKNOWN;
}

export class SagaClients {
  private readonly availClient: grpc.Client;
  private readonly pricingClient: grpc.Client;
  private readonly paymentClient: grpc.Client;

  constructor(private readonly config: Config) {
    const availPkg = grpc.loadPackageDefinition(
      protoLoader.loadSync(config.AVAILABILITY_PROTO_PATH, LOADER_OPTS),
    ) as unknown as { staywise: { availability: { v1: { AvailabilityService: grpc.ServiceClientConstructor } } } };
    this.availClient = new availPkg.staywise.availability.v1.AvailabilityService(
      config.AVAILABILITY_GRPC_ADDR,
      grpc.credentials.createInsecure(),
    );

    const pricingPkg = grpc.loadPackageDefinition(
      protoLoader.loadSync(config.PRICING_PROTO_PATH, LOADER_OPTS),
    ) as unknown as { staywise: { pricing: { v1: { PricingService: grpc.ServiceClientConstructor } } } };
    this.pricingClient = new pricingPkg.staywise.pricing.v1.PricingService(
      config.PRICING_GRPC_ADDR,
      grpc.credentials.createInsecure(),
    );

    const paymentPkg = grpc.loadPackageDefinition(
      protoLoader.loadSync(config.PAYMENT_PROTO_PATH, LOADER_OPTS),
    ) as unknown as { staywise: { payment: { v1: { PaymentService: grpc.ServiceClientConstructor } } } };
    this.paymentClient = new paymentPkg.staywise.payment.v1.PaymentService(
      config.PAYMENT_GRPC_ADDR,
      grpc.credentials.createInsecure(),
    );
  }

  async getCatalogSnapshot(hotelId: string, roomTypeId: string, correlationId: string): Promise<CatalogSnapshot | null> {
    const url = `${this.config.CATALOG_SERVICE_URL}/internal/v1/hotels/${hotelId}/room-types/${roomTypeId}/snapshot`;
    const res = await fetch(url, {
      headers: {
        "x-internal-token": this.config.INTERNAL_SERVICE_TOKEN,
        "x-correlation-id": correlationId,
      },
      signal: AbortSignal.timeout(this.config.GRPC_DEADLINE_MS),
    });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`Catalog snapshot failed with status ${res.status}`);
    return (await res.json()) as CatalogSnapshot;
  }

  getQuote(req: { hotel_id: string; room_type_id: string; check_in: string; check_out: string; rooms: number }, corrId: string) {
    return this.unary<QuoteResult>(this.pricingClient, "GetQuote", req, corrId);
  }

  getCancellationAmount(
    req: {
      hotel_id: string;
      room_type_id: string;
      check_in: string;
      total_minor: string;
      currency: string;
      cancellation_free_hours: number;
      cancel_at: string;
    },
    corrId: string,
  ) {
    return this.unary<{ refundable_minor: string; penalty_minor: string; currency: string; free_cancellation: boolean; reason: string }>(
      this.pricingClient,
      "GetCancellationAmount",
      req,
      corrId,
    );
  }

  holdRooms(
    req: {
      operation_id: string;
      booking_id: string;
      hotel_id: string;
      room_type_id: string;
      check_in: string;
      check_out: string;
      quantity: number;
      ttl_seconds: number;
    },
    corrId: string,
  ) {
    return this.unary<ReservationResult>(this.availClient, "HoldRooms", req, corrId);
  }

  confirmHold(req: { operation_id: string; reservation_id: string }, corrId: string) {
    return this.unary<ReservationResult>(this.availClient, "ConfirmHold", req, corrId);
  }

  releaseReservation(req: { operation_id: string; reservation_id: string; reason: string }, corrId: string) {
    return this.unary<ReservationResult>(this.availClient, "ReleaseReservation", req, corrId);
  }

  getReservationStatus(req: { reservation_id?: string; operation_id?: string }, corrId: string) {
    return this.unary<ReservationResult>(this.availClient, "GetReservationStatus", req, corrId);
  }

  authorizePayment(
    req: { operation_id: string; booking_id: string; amount_minor: string; currency: string; payment_token: string },
    corrId: string,
  ) {
    return this.unary<PaymentResult>(this.paymentClient, "AuthorizePayment", req, corrId);
  }

  capturePayment(req: { operation_id: string; payment_id: string }, corrId: string) {
    return this.unary<PaymentResult>(this.paymentClient, "CapturePayment", req, corrId);
  }

  voidAuthorization(req: { operation_id: string; payment_id: string; reason: string }, corrId: string) {
    return this.unary<PaymentResult>(this.paymentClient, "VoidAuthorization", req, corrId);
  }

  refundPayment(req: { operation_id: string; payment_id: string; amount_minor: string; reason: string }, corrId: string) {
    return this.unary<PaymentResult>(this.paymentClient, "RefundPayment", req, corrId);
  }

  getPaymentStatus(req: { payment_id?: string; operation_id?: string }, corrId: string) {
    return this.unary<PaymentResult>(this.paymentClient, "GetPaymentStatus", req, corrId);
  }

  close(): void {
    this.availClient.close();
    this.pricingClient.close();
    this.paymentClient.close();
  }

  private unary<Res>(client: grpc.Client, method: string, payload: unknown, correlationId: string): Promise<Res> {
    const md = new grpc.Metadata();
    md.set("x-internal-token", this.config.INTERNAL_SERVICE_TOKEN);
    md.set("x-correlation-id", correlationId);
    const deadline = new Date(Date.now() + this.config.GRPC_DEADLINE_MS);

    return new Promise<Res>((resolve, reject) => {
      const fn = (
        client as unknown as Record<
          string,
          (req: unknown, meta: grpc.Metadata, opts: grpc.CallOptions, cb: (err: grpc.ServiceError | null, res: Res) => void) => void
        >
      )[method];
      fn.call(client, payload, md, { deadline }, (err, res) => {
        if (err) return reject(err);
        resolve(res);
      });
    });
  }
}
