import { randomUUID, timingSafeEqual } from "node:crypto";
import * as grpc from "@grpc/grpc-js";
import protoLoader from "@grpc/proto-loader";
import type { Logger } from "pino";
import client from "prom-client";
import type { Config } from "../config.js";
import { registry } from "../metrics.js";
import { PaymentError, type PaymentRepository, type PaymentStatus, type PaymentView } from "../repository/payment-repository.js";

const paymentsTotal = new client.Counter({
  name: "staywise_payments_total",
  help: "Total payment gRPC operations by outcome",
  labelNames: ["operation", "outcome"] as const,
  registers: [registry],
});

const STATUS_TO_PROTO: Record<PaymentStatus, number> = {
  INITIATED: 1,
  AUTHORIZED: 2,
  CAPTURED: 3,
  VOIDED: 4,
  REFUNDED: 5,
  FAILED: 6,
};

function toProtoPayment(p: PaymentView) {
  return {
    payment_id: p.paymentId,
    booking_id: p.bookingId,
    amount_minor: String(p.amountMinor),
    refunded_minor: String(p.refundedMinor),
    currency: p.currency,
    status: STATUS_TO_PROTO[p.status] ?? 0,
    provider_ref: p.providerRef,
    failure_reason: p.failureReason,
    operation_id: p.operationId,
  };
}

function toGrpcError(err: unknown): grpc.ServiceError {
  if (err instanceof PaymentError) {
    const codeMap = {
      INVALID_ARGUMENT: grpc.status.INVALID_ARGUMENT,
      NOT_FOUND: grpc.status.NOT_FOUND,
      FAILED_PRECONDITION: grpc.status.FAILED_PRECONDITION,
      UNAVAILABLE: grpc.status.UNAVAILABLE,
    } as const;
    return { name: err.name, message: err.message, code: codeMap[err.code], details: err.message, metadata: new grpc.Metadata() };
  }
  const message = err instanceof Error ? err.message : "Internal error";
  return { name: "Error", message, code: grpc.status.INTERNAL, details: message, metadata: new grpc.Metadata() };
}

export function createGrpcServer(config: Config, repo: PaymentRepository, logger: Logger): grpc.Server {
  const def = protoLoader.loadSync(config.PROTO_PATH, {
    keepCase: true,
    longs: String,
    enums: Number,
    defaults: true,
    oneofs: true,
  });
  const proto = grpc.loadPackageDefinition(def) as unknown as {
    staywise: { payment: { v1: { PaymentService: grpc.ServiceClientConstructor } } };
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
          paymentsTotal.inc({ operation: method, outcome: "ok" });
          logger.info({ rpc: method, correlationId: corrId, durationMs: Date.now() - start }, "gRPC call succeeded");
          callback(null, res);
        })
        .catch((err) => {
          paymentsTotal.inc({ operation: method, outcome: "error" });
          const grpcErr = toGrpcError(err);
          logger.warn({ rpc: method, correlationId: corrId, code: grpcErr.code, msg: grpcErr.message }, "gRPC call failed");
          callback(grpcErr);
        });
    };
  }

  const server = new grpc.Server();
  server.addService(proto.staywise.payment.v1.PaymentService.service, {
    AuthorizePayment: authorize("AuthorizePayment", async (call: grpc.ServerUnaryCall<{
      operation_id: string;
      booking_id: string;
      amount_minor: string;
      currency: string;
      payment_token: string;
    }, unknown>, corrId: string) => {
      const req = call.request;
      if (!req.operation_id || !req.booking_id) {
        throw new PaymentError("INVALID_ARGUMENT", "operation_id and booking_id are required.");
      }
      const view = await repo.authorizePayment({
        operationId: req.operation_id,
        bookingId: req.booking_id,
        amountMinor: Number(req.amount_minor),
        currency: req.currency || "INR",
        paymentToken: req.payment_token || "tok_ok",
        correlationId: corrId,
      });
      return toProtoPayment(view);
    }),

    CapturePayment: authorize("CapturePayment", async (call: grpc.ServerUnaryCall<{
      operation_id: string;
      payment_id: string;
    }, unknown>, corrId: string) => {
      const req = call.request;
      if (!req.operation_id || !req.payment_id) {
        throw new PaymentError("INVALID_ARGUMENT", "operation_id and payment_id are required.");
      }
      const view = await repo.capturePayment({
        operationId: req.operation_id,
        paymentId: req.payment_id,
        correlationId: corrId,
        timeoutDelayMs: config.MOCK_TIMEOUT_DELAY_MS,
      });
      return toProtoPayment(view);
    }),

    VoidAuthorization: authorize("VoidAuthorization", async (call: grpc.ServerUnaryCall<{
      operation_id: string;
      payment_id: string;
      reason: string;
    }, unknown>) => {
      const req = call.request;
      if (!req.operation_id || !req.payment_id) {
        throw new PaymentError("INVALID_ARGUMENT", "operation_id and payment_id are required.");
      }
      const view = await repo.voidAuthorization(req.operation_id, req.payment_id, req.reason);
      return toProtoPayment(view);
    }),

    RefundPayment: authorize("RefundPayment", async (call: grpc.ServerUnaryCall<{
      operation_id: string;
      payment_id: string;
      amount_minor: string;
    }, unknown>) => {
      const req = call.request;
      if (!req.operation_id || !req.payment_id) {
        throw new PaymentError("INVALID_ARGUMENT", "operation_id and payment_id are required.");
      }
      const view = await repo.refundPayment(req.operation_id, req.payment_id, Number(req.amount_minor));
      return toProtoPayment(view);
    }),

    GetPaymentStatus: authorize("GetPaymentStatus", async (call: grpc.ServerUnaryCall<{
      payment_id: string;
      operation_id: string;
    }, unknown>) => {
      const req = call.request;
      const view = await repo.getPaymentStatus(req.payment_id || undefined, req.operation_id || undefined);
      return toProtoPayment(view);
    }),
  });

  return server;
}
