import { randomUUID } from "node:crypto";
import express, { type Express, type NextFunction, type Request, type Response } from "express";
import { jwtVerify } from "jose";
import type { Logger } from "pino";
import client from "prom-client";
import { z } from "zod";
import type { Config } from "./config.js";
import { metricsHandler, metricsMiddleware, registry } from "./metrics.js";
import type { BookingRepository } from "./repository/booking-repository.js";
import { CheckoutSagaError, type CheckoutSaga } from "./saga/checkout-saga.js";
import type { CancellationSaga } from "./saga/cancellation-saga.js";

const createBookingSchema = z.object({
  hotelId: z.string().uuid(),
  roomTypeId: z.string().uuid(),
  checkIn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  checkOut: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  rooms: z.number().int().min(1).max(10).default(1),
  adults: z.number().int().min(1).max(20).default(2),
  paymentToken: z.string().min(1).max(120).default("tok_ok"),
}).strict();

const cancelBookingSchema = z.object({
  reason: z.string().max(300).optional(),
}).strict().optional();

interface Principal {
  userId: string;
  role: string;
}

interface BookingRequest extends Request {
  requestId?: string;
  correlationId?: string;
  principal?: Principal;
}

export interface AppDeps {
  config: Config;
  logger: Logger;
  repo: BookingRepository;
  checkoutSaga: CheckoutSaga;
  cancellationSaga: CancellationSaga;
  checkReady: () => Promise<boolean>;
}

const bookingsTotal = new client.Counter({
  name: "staywise_bookings_total",
  help: "Total booking outcomes",
  labelNames: ["status"] as const,
  registers: [registry],
});

export function buildApp({ config, logger, repo, checkoutSaga, cancellationSaga, checkReady }: AppDeps): Express {
  const app = express();
  const jwtKey = new TextEncoder().encode(config.JWT_SECRET);

  app.disable("x-powered-by");
  app.use(express.json({ limit: "1mb" }));
  app.use(metricsMiddleware);
  app.get("/metrics", metricsHandler);

  app.use((req: BookingRequest, res: Response, next: NextFunction) => {
    const reqIdHeader = req.headers["x-request-id"];
    const corrHeader = req.headers["x-correlation-id"];
    const reqId = typeof reqIdHeader === "string" && reqIdHeader.length > 0 ? reqIdHeader : randomUUID();
    const corrId = typeof corrHeader === "string" && corrHeader.length > 0 ? corrHeader : reqId;
    req.requestId = reqId;
    req.correlationId = corrId;
    res.setHeader("x-request-id", reqId);
    res.setHeader("x-correlation-id", corrId);
    next();
  });

  async function requireAuth(req: BookingRequest, res: Response, next: NextFunction): Promise<void> {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      res.status(401).json({ code: "UNAUTHORIZED", message: "Missing or invalid authorization header.", requestId: req.requestId });
      return;
    }
    try {
      const token = authHeader.slice("Bearer ".length).trim();
      const { payload } = await jwtVerify(token, jwtKey, {
        issuer: config.JWT_ISSUER,
        audience: config.JWT_AUDIENCE,
      });
      if (typeof payload.sub !== "string" || typeof payload.role !== "string") {
        throw new Error("Invalid claims");
      }
      req.principal = { userId: payload.sub, role: payload.role };
      next();
    } catch {
      res.status(401).json({ code: "INVALID_TOKEN", message: "Access token is invalid or expired.", requestId: req.requestId });
    }
  }

  app.get("/health/live", (_req, res) => {
    res.json({ status: "ok", service: "booking-service" });
  });

  app.get("/health/ready", async (_req, res) => {
    const ready = await checkReady();
    if (!ready) {
      res.status(503).json({ status: "not_ready", service: "booking-service" });
      return;
    }
    res.json({ status: "ready", service: "booking-service" });
  });

  app.post("/api/v1/bookings", requireAuth, async (req: BookingRequest, res) => {
    const idempotencyKey = req.headers["idempotency-key"];
    if (typeof idempotencyKey !== "string" || idempotencyKey.trim().length < 8) {
      res.status(400).json({
        code: "IDEMPOTENCY_KEY_REQUIRED",
        message: "Idempotency-Key header (min 8 chars) is required.",
        requestId: req.requestId,
      });
      return;
    }
    const body = createBookingSchema.parse(req.body);
    if (body.checkOut <= body.checkIn) {
      res.status(400).json({
        code: "INVALID_DATE_RANGE",
        message: "checkOut must be after checkIn.",
        requestId: req.requestId,
      });
      return;
    }

    const { booking, replayed } = await checkoutSaga.execute({
      userId: req.principal!.userId,
      idempotencyKey: idempotencyKey.trim(),
      hotelId: body.hotelId,
      roomTypeId: body.roomTypeId,
      checkIn: body.checkIn,
      checkOut: body.checkOut,
      rooms: body.rooms,
      adults: body.adults,
      paymentToken: body.paymentToken,
      correlationId: req.correlationId ?? req.requestId ?? randomUUID(),
    });

    const httpStatus = replayed
      ? 200
      : booking.status === "CONFIRMED"
        ? 201
        : booking.status === "PENDING"
          ? 202
          : 422;

    if (!replayed) {
      bookingsTotal.inc({ status: booking.status });
    }
    res.status(httpStatus).json({ booking, replayed });
  });

  app.get("/api/v1/users/me/bookings", requireAuth, async (req: BookingRequest, res) => {
    const bookings = await repo.listByUser(req.principal!.userId);
    res.json({ bookings });
  });

  app.get("/api/v1/bookings/:bookingId", requireAuth, async (req: BookingRequest, res) => {
    const bookingId = z.string().uuid().parse(req.params.bookingId);
    const booking = await repo.findById(bookingId);
    if (!booking) {
      res.status(404).json({ code: "BOOKING_NOT_FOUND", message: "Booking not found.", requestId: req.requestId });
      return;
    }
    if (req.principal!.role !== "ADMIN" && booking.userId !== req.principal!.userId) {
      res.status(403).json({ code: "FORBIDDEN", message: "You do not have access to this booking.", requestId: req.requestId });
      return;
    }
    const sagaSteps = await repo.getSagaSteps(bookingId);
    res.json({ booking, sagaSteps });
  });

  app.post("/api/v1/bookings/:bookingId/cancel", requireAuth, async (req: BookingRequest, res) => {
    const bookingId = z.string().uuid().parse(req.params.bookingId);
    const body = cancelBookingSchema.parse(req.body);
    const result = await cancellationSaga.execute({
      bookingId,
      userId: req.principal!.userId,
      role: req.principal!.role,
      reason: body?.reason,
      correlationId: req.correlationId ?? req.requestId ?? randomUUID(),
    });
    const status = result.replayed
      ? 200
      : result.booking.status === "CANCELLATION_PENDING"
        ? 202
        : 200;
    if (!result.replayed) {
      bookingsTotal.inc({ status: result.booking.status });
    }
    res.status(status).json(result);
  });

  app.use((req: BookingRequest, res: Response) => {
    res.status(404).json({ code: "NOT_FOUND", message: "Route not found.", requestId: req.requestId });
  });

  app.use((err: Error, req: BookingRequest, res: Response, _next: NextFunction) => {
    if (err instanceof CheckoutSagaError) {
      res.status(err.statusCode).json({ code: err.code, message: err.message, requestId: req.requestId });
      return;
    }
    if (err instanceof z.ZodError) {
      res.status(400).json({
        code: "VALIDATION_ERROR",
        message: "Request validation failed.",
        details: err.flatten().fieldErrors,
        requestId: req.requestId,
      });
      return;
    }
    logger.error({ err, requestId: req.requestId }, "Unhandled booking error");
    res.status(500).json({ code: "INTERNAL_ERROR", message: "An unexpected error occurred.", requestId: req.requestId });
  });

  return app;
}
