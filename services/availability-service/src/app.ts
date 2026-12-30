import { randomUUID } from "node:crypto";
import express, { type Express, type NextFunction, type Request, type Response } from "express";
import { jwtVerify } from "jose";
import type { Logger } from "pino";
import { z } from "zod";
import type { Config } from "./config.js";
import { metricsHandler, metricsMiddleware } from "./metrics.js";
import { AvailabilityError, type AvailabilityRepository } from "./repository/availability-repository.js";

const uuidSchema = z.string().uuid();
const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

const putInventorySchema = z.object({
  from: dateSchema,
  to: dateSchema,
  totalQuantity: z.number().int().min(0).max(10000),
}).strict();

const getInventoryQuerySchema = z.object({
  from: dateSchema,
  to: dateSchema,
});

interface Principal {
  userId: string;
  role: string;
}

interface AvailRequest extends Request {
  requestId?: string;
  correlationId?: string;
  principal?: Principal;
}

export interface AppDeps {
  config: Config;
  logger: Logger;
  repo: AvailabilityRepository;
  checkReady: () => Promise<boolean>;
}

export function buildApp({ config, logger, repo, checkReady }: AppDeps): Express {
  const app = express();
  const jwtKey = new TextEncoder().encode(config.JWT_SECRET);

  app.disable("x-powered-by");
  app.use(express.json({ limit: "1mb" }));
  app.use(metricsMiddleware);
  app.get("/metrics", metricsHandler);

  app.use((req: AvailRequest, res: Response, next: NextFunction) => {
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

  async function requireAuth(req: AvailRequest, res: Response, next: NextFunction): Promise<void> {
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

  async function assertManagerOwnsHotel(
    principal: Principal,
    hotelId: string,
    roomTypeId: string,
    correlationId: string,
  ): Promise<{ ok: boolean; status?: number; code?: string; message?: string }> {
    if (principal.role !== "HOTEL_MANAGER" && principal.role !== "ADMIN") {
      return { ok: false, status: 403, code: "FORBIDDEN", message: "Only hotel managers or admins can manage inventory." };
    }
    const url = `${config.CATALOG_SERVICE_URL}/internal/v1/hotels/${hotelId}/room-types/${roomTypeId}/snapshot`;
    let resp: globalThis.Response;
    try {
      resp = await fetch(url, {
        headers: {
          "x-internal-token": config.INTERNAL_SERVICE_TOKEN,
          "x-correlation-id": correlationId,
        },
        signal: AbortSignal.timeout(4000),
      });
    } catch {
      return { ok: false, status: 502, code: "CATALOG_UNAVAILABLE", message: "Unable to verify hotel ownership." };
    }
    if (resp.status === 404) {
      return { ok: false, status: 404, code: "ROOM_TYPE_NOT_FOUND", message: "Hotel or room type not found." };
    }
    if (!resp.ok) {
      return { ok: false, status: 502, code: "CATALOG_ERROR", message: "Failed to verify hotel ownership." };
    }
    const snap = (await resp.json()) as { managerId?: string };
    if (principal.role !== "ADMIN" && snap.managerId !== principal.userId) {
      return { ok: false, status: 403, code: "FORBIDDEN", message: "You do not manage this hotel." };
    }
    return { ok: true };
  }

  app.get("/health/live", (_req, res) => {
    res.json({ status: "ok", service: "availability-service" });
  });

  app.get("/health/ready", async (_req, res) => {
    const ready = await checkReady();
    if (!ready) {
      res.status(503).json({ status: "not_ready", service: "availability-service" });
      return;
    }
    res.json({ status: "ready", service: "availability-service" });
  });

  app.put("/api/v1/hotels/:hotelId/room-types/:roomTypeId/inventory", requireAuth, async (req: AvailRequest, res) => {
    const hotelId = uuidSchema.parse(req.params.hotelId);
    const roomTypeId = uuidSchema.parse(req.params.roomTypeId);
    const body = putInventorySchema.parse(req.body);

    const authz = await assertManagerOwnsHotel(req.principal!, hotelId, roomTypeId, req.correlationId ?? req.requestId ?? randomUUID());
    if (!authz.ok) {
      res.status(authz.status!).json({ code: authz.code, message: authz.message, requestId: req.requestId });
      return;
    }

    const items = await repo.setInventory({
      hotelId,
      roomTypeId,
      from: body.from,
      to: body.to,
      totalQuantity: body.totalQuantity,
      actorId: req.principal!.userId,
    });
    res.json({ hotelId, roomTypeId, items });
  });

  app.get("/api/v1/hotels/:hotelId/room-types/:roomTypeId/inventory", requireAuth, async (req: AvailRequest, res) => {
    const hotelId = uuidSchema.parse(req.params.hotelId);
    const roomTypeId = uuidSchema.parse(req.params.roomTypeId);
    const query = getInventoryQuerySchema.parse(req.query);

    const authz = await assertManagerOwnsHotel(req.principal!, hotelId, roomTypeId, req.correlationId ?? req.requestId ?? randomUUID());
    if (!authz.ok) {
      res.status(authz.status!).json({ code: authz.code, message: authz.message, requestId: req.requestId });
      return;
    }

    const items = await repo.getInventory(hotelId, roomTypeId, query.from, query.to);
    res.json({ hotelId, roomTypeId, items });
  });

  app.use((req: AvailRequest, res: Response) => {
    res.status(404).json({ code: "NOT_FOUND", message: "Route not found.", requestId: req.requestId });
  });

  app.use((err: Error, req: AvailRequest, res: Response, _next: NextFunction) => {
    if (err instanceof AvailabilityError) {
      const status = err.code === "NOT_FOUND" ? 404 : err.code === "FAILED_PRECONDITION" ? 409 : 400;
      res.status(status).json({ code: err.code, message: err.message, requestId: req.requestId });
      return;
    }
    if (err instanceof z.ZodError) {
      res.status(400).json({ code: "VALIDATION_ERROR", message: "Request validation failed.", details: err.flatten().fieldErrors, requestId: req.requestId });
      return;
    }
    logger.error({ err, requestId: req.requestId }, "Unhandled availability error");
    res.status(500).json({ code: "INTERNAL_ERROR", message: "An unexpected error occurred.", requestId: req.requestId });
  });

  return app;
}
