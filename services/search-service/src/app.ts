import { randomUUID } from "node:crypto";
import express, { type Express, type NextFunction, type Request, type Response } from "express";
import type { Logger } from "pino";
import { z } from "zod";
import type { SearchRepository } from "./repository/search-repository.js";

const searchQuerySchema = z.object({
  destination: z.string().trim().min(1).max(120),
  checkIn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  checkOut: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  adults: z.coerce.number().int().min(1).max(20).default(2),
  rooms: z.coerce.number().int().min(1).max(10).default(1),
  propertyType: z.enum(["HOTEL", "RESORT", "APARTMENT", "HOSTEL", "VILLA"]).optional(),
  minRating: z.coerce.number().int().min(1).max(5).optional(),
  amenities: z.string().optional(),
});

interface SearchRequest extends Request {
  requestId?: string;
}

export interface AppDeps {
  logger: Logger;
  repo: SearchRepository;
  checkReady: () => Promise<boolean>;
}

export function buildApp({ logger, repo, checkReady }: AppDeps): Express {
  const app = express();
  app.disable("x-powered-by");

  app.use((req: SearchRequest, res: Response, next: NextFunction) => {
    const reqIdHeader = req.headers["x-request-id"];
    const corrHeader = req.headers["x-correlation-id"];
    const reqId = typeof reqIdHeader === "string" && reqIdHeader.length > 0 ? reqIdHeader : randomUUID();
    const corrId = typeof corrHeader === "string" && corrHeader.length > 0 ? corrHeader : reqId;
    req.requestId = reqId;
    res.setHeader("x-request-id", reqId);
    res.setHeader("x-correlation-id", corrId);
    next();
  });

  app.get("/health/live", (_req, res) => {
    res.json({ status: "ok", service: "search-service" });
  });

  app.get("/health/ready", async (_req, res) => {
    const ready = await checkReady();
    if (!ready) {
      res.status(503).json({ status: "not_ready", service: "search-service" });
      return;
    }
    res.json({ status: "ready", service: "search-service" });
  });

  app.get("/api/v1/hotels/search", async (req: SearchRequest, res) => {
    const q = searchQuerySchema.parse(req.query);
    if (q.checkIn && q.checkOut && q.checkOut <= q.checkIn) {
      res.status(400).json({
        code: "INVALID_DATE_RANGE",
        message: "checkOut must be after checkIn.",
        requestId: req.requestId,
      });
      return;
    }
    const amenities = q.amenities
      ? q.amenities.split(",").map((s) => s.trim()).filter(Boolean)
      : undefined;

    const results = await repo.searchHotels({
      destination: q.destination,
      adults: q.adults,
      rooms: q.rooms,
      propertyType: q.propertyType,
      minRating: q.minRating,
      amenities,
    });

    res.json({
      query: {
        destination: q.destination,
        checkIn: q.checkIn ?? null,
        checkOut: q.checkOut ?? null,
        adults: q.adults,
        rooms: q.rooms,
      },
      results,
      note: "Projection-only baseline (Phase 2). Live availability and indicative pricing are integrated in Phase 5.",
    });
  });

  app.use((req: SearchRequest, res: Response) => {
    res.status(404).json({ code: "NOT_FOUND", message: "Route not found.", requestId: req.requestId });
  });

  app.use((err: Error, req: SearchRequest, res: Response, _next: NextFunction) => {
    if (err instanceof z.ZodError) {
      res.status(400).json({
        code: "VALIDATION_ERROR",
        message: "Request validation failed.",
        details: err.flatten().fieldErrors,
        requestId: req.requestId,
      });
      return;
    }
    logger.error({ err, requestId: req.requestId }, "Unhandled search error");
    res.status(500).json({ code: "INTERNAL_ERROR", message: "An unexpected error occurred.", requestId: req.requestId });
  });

  return app;
}
