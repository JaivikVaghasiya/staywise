import { randomUUID, timingSafeEqual } from "node:crypto";
import express, { type Express, type NextFunction, type Request, type Response } from "express";
import { jwtVerify } from "jose";
import type { Logger } from "pino";
import { z } from "zod";
import type { Config } from "./config.js";
import { metricsHandler, metricsMiddleware } from "./metrics.js";
import { AppError, type Principal, type Role } from "./domain/catalog.js";
import type { CatalogService } from "./service/catalog-service.js";

const propertyTypeSchema = z.enum(["HOTEL", "RESORT", "APARTMENT", "HOSTEL", "VILLA"]);

const createHotelSchema = z.object({
  name: z.string().min(1).max(200),
  description: z.string().max(2000).optional(),
  propertyType: propertyTypeSchema,
  city: z.string().min(1).max(120),
  state: z.string().max(120).optional(),
  country: z.string().min(2).max(64),
  addressLine: z.string().min(1).max(300),
  postalCode: z.string().max(32).optional(),
  starRating: z.number().int().min(1).max(5),
  amenities: z.array(z.string()).optional(),
  imageUrls: z.array(z.string().url()).optional(),
  cancellationFreeHours: z.number().int().min(0).optional(),
}).strict();

const updateHotelSchema = createHotelSchema.partial().strict();

const createRoomTypeSchema = z.object({
  name: z.string().min(1).max(150),
  description: z.string().max(1000).optional(),
  maxAdults: z.number().int().min(1),
  maxChildren: z.number().int().min(0).optional(),
  bedType: z.string().max(80).optional(),
  amenities: z.array(z.string()).optional(),
  imageUrls: z.array(z.string().url()).optional(),
}).strict();

const updateRoomTypeSchema = createRoomTypeSchema.extend({
  status: z.enum(["ACTIVE", "INACTIVE"]).optional(),
}).partial().strict();

interface CatalogRequest extends Request {
  requestId?: string;
  correlationId?: string;
  principal?: Principal;
}

export interface AppDeps {
  config: Config;
  logger: Logger;
  catalogService: CatalogService;
  checkReady: () => Promise<boolean>;
}

export function buildApp({ config, logger, catalogService, checkReady }: AppDeps): Express {
  const app = express();
  const jwtKey = new TextEncoder().encode(config.JWT_SECRET);
  const internalTokenBuf = Buffer.from(config.INTERNAL_SERVICE_TOKEN);

  app.disable("x-powered-by");
  app.use(express.json({ limit: "1mb" }));
  app.use(metricsMiddleware);
  app.get("/metrics", metricsHandler);

  app.use((req: CatalogRequest, res: Response, next: NextFunction) => {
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

  async function parsePrincipal(req: Request): Promise<Principal | null> {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) return null;
    const token = authHeader.slice("Bearer ".length).trim();
    const { payload } = await jwtVerify(token, jwtKey, {
      issuer: config.JWT_ISSUER,
      audience: config.JWT_AUDIENCE,
    });
    if (typeof payload.sub !== "string" || typeof payload.role !== "string") {
      throw new Error("Invalid token claims");
    }
    return {
      userId: payload.sub,
      email: typeof payload.email === "string" ? payload.email : "",
      role: payload.role as Role,
    };
  }

  async function requireAuth(req: CatalogRequest, _res: Response, next: NextFunction): Promise<void> {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      throw new AppError(401, "UNAUTHORIZED", "Missing or invalid authorization header.");
    }
    try {
      const principal = await parsePrincipal(req);
      if (!principal) throw new Error("Missing principal");
      req.principal = principal;
      next();
    } catch {
      throw new AppError(401, "INVALID_TOKEN", "Access token is invalid or expired.");
    }
  }

  function requireInternal(req: Request, _res: Response, next: NextFunction): void {
    const raw = req.headers["x-internal-token"];
    const providedBuf = typeof raw === "string" ? Buffer.from(raw) : Buffer.alloc(0);
    if (providedBuf.length !== internalTokenBuf.length || !timingSafeEqual(providedBuf, internalTokenBuf)) {
      throw new AppError(401, "INVALID_INTERNAL_TOKEN", "Missing or invalid internal service token.");
    }
    next();
  }

  app.get("/health/live", (_req, res) => {
    res.json({ status: "ok", service: "hotel-catalog-service" });
  });

  app.get("/health/ready", async (_req, res) => {
    const ready = await checkReady();
    if (!ready) {
      res.status(503).json({ status: "not_ready", service: "hotel-catalog-service" });
      return;
    }
    res.json({ status: "ready", service: "hotel-catalog-service" });
  });

  app.post("/api/v1/hotels", requireAuth, async (req: CatalogRequest, res) => {
    const body = createHotelSchema.parse(req.body);
    const hotel = await catalogService.createHotel(req.principal!, body);
    res.status(201).json(hotel);
  });

  app.get("/api/v1/hotels/:hotelId", async (req: CatalogRequest, res) => {
    let principal: Principal | null = null;
    try {
      principal = await parsePrincipal(req);
    } catch {
      principal = null;
    }
    const hotel = await catalogService.getHotel(principal, String(req.params.hotelId));
    res.json(hotel);
  });

  app.patch("/api/v1/hotels/:hotelId", requireAuth, async (req: CatalogRequest, res) => {
    const body = updateHotelSchema.parse(req.body);
    const hotel = await catalogService.updateHotel(req.principal!, String(req.params.hotelId), body, req.correlationId ?? req.requestId ?? randomUUID());
    res.json(hotel);
  });

  app.post("/api/v1/hotels/:hotelId/publish", requireAuth, async (req: CatalogRequest, res) => {
    const hotel = await catalogService.publishHotel(req.principal!, String(req.params.hotelId), req.correlationId ?? req.requestId ?? randomUUID());
    res.json(hotel);
  });

  app.post("/api/v1/hotels/:hotelId/room-types", requireAuth, async (req: CatalogRequest, res) => {
    const body = createRoomTypeSchema.parse(req.body);
    const rt = await catalogService.createRoomType(req.principal!, String(req.params.hotelId), body, req.correlationId ?? req.requestId ?? randomUUID());
    res.status(201).json(rt);
  });

  app.patch("/api/v1/hotels/:hotelId/room-types/:roomTypeId", requireAuth, async (req: CatalogRequest, res) => {
    const body = updateRoomTypeSchema.parse(req.body);
    const rt = await catalogService.updateRoomType(
      req.principal!,
      String(req.params.hotelId),
      String(req.params.roomTypeId),
      body,
      req.correlationId ?? req.requestId ?? randomUUID(),
    );
    res.json(rt);
  });

  app.get("/internal/v1/hotels/:hotelId/room-types/:roomTypeId/snapshot", requireInternal, async (req, res) => {
    const snap = await catalogService.getBookingSnapshot(
      String(req.params.hotelId),
      String(req.params.roomTypeId),
    );
    res.json(snap);
  });

  app.use((req: CatalogRequest, res: Response) => {
    res.status(404).json({ code: "NOT_FOUND", message: "Route not found.", requestId: req.requestId });
  });

  app.use((err: Error & { status?: number; type?: string }, req: CatalogRequest, res: Response, _next: NextFunction) => {
    if (err instanceof AppError) {
      res.status(err.statusCode).json({
        code: err.code,
        message: err.message,
        details: err.details ?? null,
        requestId: req.requestId,
      });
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
    if (err.type === "entity.parse.failed" || err.status === 400) {
      res.status(400).json({ code: "BAD_REQUEST", message: "Invalid JSON payload.", requestId: req.requestId });
      return;
    }
    logger.error({ err, requestId: req.requestId }, "Unhandled error");
    res.status(500).json({ code: "INTERNAL_ERROR", message: "An unexpected error occurred.", requestId: req.requestId });
  });

  return app;
}
