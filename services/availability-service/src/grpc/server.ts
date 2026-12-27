import { randomUUID, timingSafeEqual } from "node:crypto";
import * as grpc from "@grpc/grpc-js";
import protoLoader from "@grpc/proto-loader";
import type { Logger } from "pino";
import type { Config } from "../config.js";
import {
  AvailabilityError,
  type AvailabilityRepository,
  type ReservationStatus,
  type ReservationView,
} from "../repository/availability-repository.js";

const STATUS_TO_PROTO: Record<ReservationStatus, number> = {
  HELD: 1,
  CONFIRMED: 2,
  RELEASED: 3,
  EXPIRED: 4,
};

function toProtoReservation(r: ReservationView) {
  return {
    reservation_id: r.reservationId,
    booking_id: r.bookingId,
    hotel_id: r.hotelId,
    room_type_id: r.roomTypeId,
    check_in: r.checkIn,
    check_out: r.checkOut,
    quantity: r.quantity,
    status: STATUS_TO_PROTO[r.status] ?? 0,
    expires_at: r.expiresAt,
    operation_id: r.operationId,
  };
}

function toGrpcError(err: unknown): grpc.ServiceError {
  if (err instanceof AvailabilityError) {
    const codeMap = {
      INVALID_ARGUMENT: grpc.status.INVALID_ARGUMENT,
      NOT_FOUND: grpc.status.NOT_FOUND,
      FAILED_PRECONDITION: grpc.status.FAILED_PRECONDITION,
      ALREADY_EXISTS: grpc.status.ALREADY_EXISTS,
    } as const;
    return { name: err.name, message: err.message, code: codeMap[err.code], details: err.message, metadata: new grpc.Metadata() };
  }
  const message = err instanceof Error ? err.message : "Internal error";
  return { name: "Error", message, code: grpc.status.INTERNAL, details: message, metadata: new grpc.Metadata() };
}

export function createGrpcServer(
  config: Config,
  repo: AvailabilityRepository,
  logger: Logger,
): grpc.Server {
  const pkgDef = protoLoader.loadSync(config.PROTO_PATH, {
    keepCase: true,
    longs: String,
    enums: Number,
    defaults: true,
    oneofs: true,
  });
  const proto = grpc.loadPackageDefinition(pkgDef) as unknown as {
    staywise: { availability: { v1: { AvailabilityService: grpc.ServiceClientConstructor } } };
  };

  const internalTokenBuf = Buffer.from(config.INTERNAL_SERVICE_TOKEN);

  function authorize<Req, Res>(
    method: string,
    handler: (call: grpc.ServerUnaryCall<Req, Res>, correlationId: string) => Promise<Res>,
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
      handler(call, corrId)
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
  server.addService(proto.staywise.availability.v1.AvailabilityService.service, {
    CheckAvailability: authorize("CheckAvailability", async (call: grpc.ServerUnaryCall<{
      items: Array<{ hotel_id: string; room_type_id: string }>;
      check_in: string;
      check_out: string;
      quantity: number;
    }, unknown>) => {
      const req = call.request;
      if (req.quantity < 1) {
        throw new AvailabilityError("INVALID_ARGUMENT", "quantity must be >= 1.");
      }
      const results = await repo.checkAvailability(
        (req.items ?? []).map((i) => ({ hotelId: i.hotel_id, roomTypeId: i.room_type_id })),
        req.check_in,
        req.check_out,
        req.quantity,
      );
      return {
        results: results.map((r) => ({
          hotel_id: r.hotelId,
          room_type_id: r.roomTypeId,
          available: r.available,
          min_available_rooms: r.minAvailableRooms,
        })),
      };
    }),

    HoldRooms: authorize("HoldRooms", async (call: grpc.ServerUnaryCall<{
      operation_id: string;
      booking_id: string;
      hotel_id: string;
      room_type_id: string;
      check_in: string;
      check_out: string;
      quantity: number;
      ttl_seconds: number;
    }, unknown>) => {
      const req = call.request;
      if (!req.operation_id || !req.hotel_id || !req.room_type_id) {
        throw new AvailabilityError("INVALID_ARGUMENT", "operation_id, hotel_id, and room_type_id are required.");
      }
      const ttl = req.ttl_seconds > 0 ? req.ttl_seconds : config.DEFAULT_HOLD_TTL_SECONDS;
      const reservation = await repo.holdRooms({
        operationId: req.operation_id,
        bookingId: req.booking_id || req.operation_id,
        hotelId: req.hotel_id,
        roomTypeId: req.room_type_id,
        checkIn: req.check_in,
        checkOut: req.check_out,
        quantity: req.quantity,
        ttlSeconds: ttl,
      });
      return toProtoReservation(reservation);
    }),

    ConfirmHold: authorize("ConfirmHold", async (call: grpc.ServerUnaryCall<{
      operation_id: string;
      reservation_id: string;
    }, unknown>) => {
      const req = call.request;
      if (!req.operation_id || !req.reservation_id) {
        throw new AvailabilityError("INVALID_ARGUMENT", "operation_id and reservation_id are required.");
      }
      const reservation = await repo.confirmHold(req.operation_id, req.reservation_id);
      return toProtoReservation(reservation);
    }),

    ReleaseReservation: authorize("ReleaseReservation", async (call: grpc.ServerUnaryCall<{
      operation_id: string;
      reservation_id: string;
    }, unknown>, corrId: string) => {
      const req = call.request;
      if (!req.operation_id || !req.reservation_id) {
        throw new AvailabilityError("INVALID_ARGUMENT", "operation_id and reservation_id are required.");
      }
      const reservation = await repo.releaseReservation(req.operation_id, req.reservation_id, corrId);
      return toProtoReservation(reservation);
    }),

    GetReservationStatus: authorize("GetReservationStatus", async (call: grpc.ServerUnaryCall<{
      reservation_id: string;
      operation_id: string;
    }, unknown>) => {
      const req = call.request;
      const reservation = await repo.getReservationStatus(
        req.reservation_id || undefined,
        req.operation_id || undefined,
      );
      return toProtoReservation(reservation);
    }),
  });

  return server;
}
