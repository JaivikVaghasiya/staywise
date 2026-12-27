import { randomUUID, timingSafeEqual } from "node:crypto";
import * as grpc from "@grpc/grpc-js";
import protoLoader from "@grpc/proto-loader";
import type { Logger } from "pino";
import type { Config } from "../config.js";
import { calculateCancellation, PricingError } from "../domain/pricing.js";
import type { PricingRepository, QuoteView } from "../repository/pricing-repository.js";

function toProtoQuote(q: QuoteView) {
  return {
    quote_id: q.quoteId,
    hotel_id: q.hotelId,
    room_type_id: q.roomTypeId,
    check_in: q.checkIn,
    check_out: q.checkOut,
    rooms: q.rooms,
    currency: q.currency,
    nightly_prices: q.nightlyPrices.map((n) => ({
      stay_date: n.stayDate,
      amount_minor: String(n.amountMinor),
      seasonal_override: n.seasonalOverride,
    })),
    subtotal_minor: String(q.subtotalMinor),
    discount_minor: String(q.discountMinor),
    tax_minor: String(q.taxMinor),
    fee_minor: String(q.feeMinor),
    total_minor: String(q.totalMinor),
    expires_at: q.expiresAt,
  };
}

function toGrpcError(err: unknown): grpc.ServiceError {
  if (err instanceof PricingError) {
    const code = err.code === "NOT_FOUND" ? grpc.status.NOT_FOUND : grpc.status.INVALID_ARGUMENT;
    return { name: err.name, message: err.message, code, details: err.message, metadata: new grpc.Metadata() };
  }
  const message = err instanceof Error ? err.message : "Internal error";
  return { name: "Error", message, code: grpc.status.INTERNAL, details: message, metadata: new grpc.Metadata() };
}

export function createGrpcServer(config: Config, repo: PricingRepository, logger: Logger): grpc.Server {
  const pkgDef = protoLoader.loadSync(config.PROTO_PATH, {
    keepCase: true,
    longs: String,
    enums: Number,
    defaults: true,
    oneofs: true,
  });
  const proto = grpc.loadPackageDefinition(pkgDef) as unknown as {
    staywise: { pricing: { v1: { PricingService: grpc.ServiceClientConstructor } } };
  };

  const internalTokenBuf = Buffer.from(config.INTERNAL_SERVICE_TOKEN);

  function authorize<Req, Res>(
    method: string,
    handler: (call: grpc.ServerUnaryCall<Req, Res>) => Promise<Res>,
  ): grpc.handleUnaryCall<Req, Res> {
    return (call, callback) => {
      const provided = String(call.metadata.get("x-internal-token")[0] ?? "");
      const providedBuf = Buffer.from(provided);
      if (providedBuf.length !== internalTokenBuf.length || !timingSafeEqual(providedBuf, internalTokenBuf)) {
        callback({
          name: "Unauthenticated",
          message: "Missing or invalid internal service token.",
          code: grpc.status.UNAUTHENTICATED,
          details: "Missing or invalid internal service token.",
          metadata: new grpc.Metadata(),
        });
        return;
      }

      const corrId = String(call.metadata.get("x-correlation-id")[0] ?? call.metadata.get("x-request-id")[0] ?? randomUUID());
      const start = Date.now();
      handler(call)
        .then((res) => {
          logger.info({ rpc: method, correlationId: corrId, durationMs: Date.now() - start }, "gRPC call succeeded");
          callback(null, res);
        })
        .catch((err) => {
          const grpcErr = toGrpcError(err);
          logger.warn({ rpc: method, correlationId: corrId, code: grpcErr.code, msg: grpcErr.message }, "gRPC call failed");
          callback(grpcErr);
        });
    };
  }

  const server = new grpc.Server();
  server.addService(proto.staywise.pricing.v1.PricingService.service, {
    GetQuote: authorize("GetQuote", async (call: grpc.ServerUnaryCall<{
      hotel_id: string;
      room_type_id: string;
      check_in: string;
      check_out: string;
      rooms: number;
    }, unknown>) => {
      const req = call.request;
      if (!req.hotel_id || !req.room_type_id) {
        throw new PricingError("INVALID_ARGUMENT", "hotel_id and room_type_id are required.");
      }
      const quote = await repo.createQuote({
        hotelId: req.hotel_id,
        roomTypeId: req.room_type_id,
        checkIn: req.check_in,
        checkOut: req.check_out,
        rooms: req.rooms > 0 ? req.rooms : 1,
        ttlSeconds: config.QUOTE_TTL_SECONDS,
      });
      return toProtoQuote(quote);
    }),

    GetQuotesForSearch: authorize("GetQuotesForSearch", async (call: grpc.ServerUnaryCall<{
      items: Array<{ hotel_id: string; room_type_id: string }>;
      check_in: string;
      check_out: string;
      rooms: number;
    }, unknown>) => {
      const req = call.request;
      const results = await repo.getQuotesForSearch(
        (req.items ?? []).map((i) => ({ hotelId: i.hotel_id, roomTypeId: i.room_type_id })),
        req.check_in,
        req.check_out,
        req.rooms > 0 ? req.rooms : 1,
      );
      return {
        results: results.map((r) => ({
          hotel_id: r.hotelId,
          room_type_id: r.roomTypeId,
          available: r.available,
          currency: r.currency,
          total_minor: String(r.totalMinor),
          avg_nightly_minor: String(r.avgNightlyMinor),
        })),
      };
    }),

    GetCancellationAmount: authorize("GetCancellationAmount", async (call: grpc.ServerUnaryCall<{
      check_in: string;
      total_minor: string;
      currency: string;
      cancellation_free_hours: number;
      cancel_at: string;
    }, unknown>) => {
      const req = call.request;
      const result = calculateCancellation({
        checkIn: req.check_in,
        totalMinor: Number(req.total_minor),
        currency: req.currency || "INR",
        cancellationFreeHours: req.cancellation_free_hours,
        cancelAtIso: req.cancel_at || undefined,
      });
      return {
        refundable_minor: String(result.refundableMinor),
        penalty_minor: String(result.penaltyMinor),
        currency: result.currency,
        free_cancellation: result.freeCancellation,
        reason: result.reason,
      };
    }),
  });

  return server;
}
