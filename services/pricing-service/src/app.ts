import { randomUUID, timingSafeEqual } from "node:crypto";
import express, { type Express, type NextFunction, type Request, type Response } from "express";
import type { Logger } from "pino";
import { z } from "zod";
import type { Config } from "./config.js";
import { metricsHandler, metricsMiddleware } from "./metrics.js";
import { PricingError } from "./domain/pricing.js";
import type { PricingRepository } from "./repository/pricing-repository.js";

const createQuoteSchema = z.object({
  hotelId: z.string().uuid(),
  roomTypeId: z.string().uuid(),
  checkIn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  checkOut: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  rooms: z.number().int().min(1).max(20).default(1),
});

interface PricingRequest extends Request {
  requestId?: string;
}

export interface AppDeps {
  config: Config;
  logger: Logger;
  repo: PricingRepository;
  checkReady: () => Promise<boolean>;
}

export function buildApp({ config, logger, repo, checkReady }: AppDeps): Express {
  const app = express();
  const internalTokenBuf = Buffer.from(config.INTERNAL_SERVICE_TOKEN);

  app.disable("x-powered-by");
  app.use(express.json({ limit: "1mb" }));
  app.use(metricsMiddleware);
  app.get("/metrics", metricsHandler);

  app.use((req: PricingRequest, res: Response, next: NextFunction) => {
    const reqIdHeader = req.headers["x-request-id"];
    const reqId = typeof reqIdHeader === "string" && reqIdHeader.length > 0 ? reqIdHeader : randomUUID();
    req.requestId = reqId;
    res.setHeader("x-request-id", reqId);
    next();
  });

  function requireInternal(req: PricingRequest, res: Response, next: NextFunction): void {
    const raw = req.headers["x-internal-token"];
    const providedBuf = typeof raw === "string" ? Buffer.from(raw) : Buffer.alloc(0);
    if (providedBuf.length !== internalTokenBuf.length || !timingSafeEqual(providedBuf, internalTokenBuf)) {
      res.status(401).json({ code: "INVALID_INTERNAL_TOKEN", message: "Missing or invalid internal service token.", requestId: req.requestId });
      return;
    }
    next();
  }

  app.get("/health/live", (_req, res) => {
    res.json({ status: "ok", service: "pricing-service" });
  });

  app.get("/health/ready", async (_req, res) => {
    const ready = await checkReady();
    if (!ready) {
      res.status(503).json({ status: "not_ready", service: "pricing-service" });
      return;
    }
    res.json({ status: "ready", service: "pricing-service" });
  });

  app.post("/api/v1/quotes", requireInternal, async (req, res) => {
    const body = createQuoteSchema.parse(req.body);
    const quote = await repo.createQuote({ ...body, ttlSeconds: config.QUOTE_TTL_SECONDS });
    res.status(201).json(quote);
  });

  app.get("/api/v1/quotes/:quoteId", requireInternal, async (req, res) => {
    const quoteId = z.string().uuid().parse(req.params.quoteId);
    const quote = await repo.getQuoteById(quoteId);
    res.json(quote);
  });

  app.use((req: PricingRequest, res: Response) => {
    res.status(404).json({ code: "NOT_FOUND", message: "Route not found.", requestId: req.requestId });
  });

  app.use((err: Error, req: PricingRequest, res: Response, _next: NextFunction) => {
    if (err instanceof PricingError) {
      res.status(err.code === "NOT_FOUND" ? 404 : 400).json({ code: err.code, message: err.message, requestId: req.requestId });
      return;
    }
    if (err instanceof z.ZodError) {
      res.status(400).json({ code: "VALIDATION_ERROR", message: "Request validation failed.", details: err.flatten().fieldErrors, requestId: req.requestId });
      return;
    }
    logger.error({ err, requestId: req.requestId }, "Unhandled pricing error");
    res.status(500).json({ code: "INTERNAL_ERROR", message: "An unexpected error occurred.", requestId: req.requestId });
  });

  return app;
}
