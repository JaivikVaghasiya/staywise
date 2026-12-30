import { randomUUID } from "node:crypto";
import express, { type Express, type NextFunction, type Request, type Response } from "express";
import type { Logger } from "pino";
import { z } from "zod";
import type { AvailabilityResult, SearchGrpcClients, SearchPriceResult } from "./clients/grpc-clients.js";
import client from "prom-client";
import { metricsMiddleware, registry } from "./metrics.js";
import type { HotelSearchResult, SearchRepository } from "./repository/search-repository.js";

const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

const searchQuerySchema = z.object({
  destination: z.string().trim().min(1).max(120),
  checkIn: dateSchema.optional(),
  checkOut: dateSchema.optional(),
  adults: z.coerce.number().int().min(1).max(20).default(2),
  rooms: z.coerce.number().int().min(1).max(10).default(1),
  propertyType: z.enum(["HOTEL", "RESORT", "APARTMENT", "HOSTEL", "VILLA"]).optional(),
  minRating: z.coerce.number().int().min(1).max(5).optional(),
  amenities: z.string().optional(),
  minPriceMinor: z.coerce.number().int().min(0).optional(),
  maxPriceMinor: z.coerce.number().int().min(0).optional(),
  sort: z.enum(["rating_desc", "price_asc", "price_desc"]).default("rating_desc"),
});

const hotelAvailabilityQuerySchema = z.object({
  checkIn: dateSchema,
  checkOut: dateSchema,
  adults: z.coerce.number().int().min(1).max(20).default(2),
  rooms: z.coerce.number().int().min(1).max(10).default(1),
});

interface SearchRequest extends Request {
  requestId?: string;
  correlationId?: string;
}

export interface AppDeps {
  logger: Logger;
  repo: SearchRepository;
  grpcClients: SearchGrpcClients;
  checkReady: () => Promise<boolean>;
}

const CHECKOUT_NOTICE =
  "Indicative availability and pricing only; final availability and price are revalidated during checkout.";

async function enrichHotels(
  hotels: HotelSearchResult[],
  checkIn: string,
  checkOut: string,
  rooms: number,
  grpcClients: SearchGrpcClients,
  logger: Logger,
  correlationId: string,
) {
  const candidates = hotels.flatMap((h) =>
    h.roomTypes.map((rt) => ({ hotelId: h.hotelId, roomTypeId: rt.roomTypeId })),
  );

  let availabilityStatus: "ok" | "degraded" | "skipped" = "skipped";
  let pricingStatus: "ok" | "degraded" | "skipped" = "skipped";
  let availMap = new Map<string, AvailabilityResult>();
  let priceMap = new Map<string, SearchPriceResult>();

  if (candidates.length > 0) {
    const [availOutcome, priceOutcome] = await Promise.allSettled([
      grpcClients.checkAvailability(candidates, checkIn, checkOut, rooms, correlationId),
      grpcClients.getQuotesForSearch(candidates, checkIn, checkOut, rooms, correlationId),
    ]);

    if (availOutcome.status === "fulfilled") {
      availMap = availOutcome.value;
      availabilityStatus = "ok";
    } else {
      availabilityStatus = "degraded";
      logger.warn(
        { err: availOutcome.reason, correlationId, breaker: grpcClients.availBreaker.getState() },
        "Availability batch RPC failed; degrading search response",
      );
    }

    if (priceOutcome.status === "fulfilled") {
      priceMap = priceOutcome.value;
      pricingStatus = "ok";
    } else {
      pricingStatus = "degraded";
      logger.warn(
        { err: priceOutcome.reason, correlationId, breaker: grpcClients.pricingBreaker.getState() },
        "Pricing batch RPC failed; degrading search response",
      );
    }
  }

  const enriched = hotels.map((h) => {
    const roomTypes = h.roomTypes.map((rt) => {
      const key = `${h.hotelId}:${rt.roomTypeId}`;
      const avail = availMap.get(key);
      const price = priceMap.get(key);
      return {
        ...rt,
        available: availabilityStatus === "ok" ? (avail?.available ?? false) : null,
        minAvailableRooms: availabilityStatus === "ok" ? (avail?.minAvailableRooms ?? 0) : null,
        indicativePrice:
          pricingStatus === "ok" && price?.available
            ? {
                currency: price.currency,
                totalMinor: price.totalMinor,
                avgNightlyMinor: price.avgNightlyMinor,
              }
            : null,
      };
    });
    const pricedTotals = roomTypes
      .map((rt) => rt.indicativePrice?.totalMinor)
      .filter((v): v is number => typeof v === "number");

    return {
      ...h,
      lowestIndicativeTotalMinor: pricedTotals.length > 0 ? Math.min(...pricedTotals) : null,
      currency: roomTypes.find((rt) => rt.indicativePrice)?.indicativePrice?.currency ?? null,
      roomTypes,
    };
  });

  return { enriched, availabilityStatus, pricingStatus };
}

const breakerStateGauge = new client.Gauge({
  name: "staywise_search_breaker_state",
  help: "Search circuit breaker state (0=CLOSED, 1=OPEN, 2=HALF_OPEN)",
  labelNames: ["dependency"] as const,
  registers: [registry],
});

function stateNum(state: string): number {
  return state === "OPEN" ? 1 : state === "HALF_OPEN" ? 2 : 0;
}

export function buildApp({ logger, repo, grpcClients, checkReady }: AppDeps): Express {
  const app = express();
  app.disable("x-powered-by");
  app.use(metricsMiddleware);
  app.get("/metrics", async (_req, res) => {
    breakerStateGauge.set({ dependency: "availability-service" }, stateNum(grpcClients.availBreaker.getState()));
    breakerStateGauge.set({ dependency: "pricing-service" }, stateNum(grpcClients.pricingBreaker.getState()));
    res.setHeader("Content-Type", registry.contentType);
    res.send(await registry.metrics());
  });

  app.use((req: SearchRequest, res: Response, next: NextFunction) => {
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

  app.get("/health/live", (_req, res) => {
    res.json({ status: "ok", service: "search-service" });
  });

  app.get("/health/ready", async (_req, res) => {
    const ready = await checkReady();
    if (!ready) {
      res.status(503).json({ status: "not_ready", service: "search-service" });
      return;
    }
    res.json({
      status: "ready",
      service: "search-service",
      breakers: {
        availability: grpcClients.availBreaker.getState(),
        pricing: grpcClients.pricingBreaker.getState(),
      },
    });
  });

  app.get("/api/v1/hotels/search", async (req: SearchRequest, res) => {
    const q = searchQuerySchema.parse(req.query);
    if ((q.checkIn && !q.checkOut) || (!q.checkIn && q.checkOut)) {
      res.status(400).json({
        code: "INVALID_DATE_RANGE",
        message: "Both checkIn and checkOut must be provided together.",
        requestId: req.requestId,
      });
      return;
    }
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

    const candidates = await repo.searchHotels({
      destination: q.destination,
      adults: q.adults,
      rooms: q.rooms,
      propertyType: q.propertyType,
      minRating: q.minRating,
      amenities,
    });

    if (!q.checkIn || !q.checkOut) {
      res.json({
        query: { destination: q.destination, checkIn: null, checkOut: null, adults: q.adults, rooms: q.rooms },
        availabilityStatus: "skipped",
        pricingStatus: "skipped",
        results: candidates,
        note: CHECKOUT_NOTICE,
      });
      return;
    }

    const { enriched, availabilityStatus, pricingStatus } = await enrichHotels(
      candidates,
      q.checkIn,
      q.checkOut,
      q.rooms,
      grpcClients,
      logger,
      req.correlationId ?? req.requestId ?? randomUUID(),
    );

    let results = enriched;
    if (availabilityStatus === "ok") {
      results = results
        .map((h) => ({ ...h, roomTypes: h.roomTypes.filter((rt) => rt.available) }))
        .filter((h) => h.roomTypes.length > 0);
    }
    if (pricingStatus === "ok" && (q.minPriceMinor !== undefined || q.maxPriceMinor !== undefined)) {
      results = results
        .map((h) => ({
          ...h,
          roomTypes: h.roomTypes.filter((rt) => {
            const total = rt.indicativePrice?.totalMinor;
            if (total === undefined) return false;
            if (q.minPriceMinor !== undefined && total < q.minPriceMinor) return false;
            if (q.maxPriceMinor !== undefined && total > q.maxPriceMinor) return false;
            return true;
          }),
        }))
        .filter((h) => h.roomTypes.length > 0);
    }

    if (q.sort === "price_asc" && pricingStatus === "ok") {
      results.sort((a, b) => (a.lowestIndicativeTotalMinor ?? Number.MAX_SAFE_INTEGER) - (b.lowestIndicativeTotalMinor ?? Number.MAX_SAFE_INTEGER));
    } else if (q.sort === "price_desc" && pricingStatus === "ok") {
      results.sort((a, b) => (b.lowestIndicativeTotalMinor ?? -1) - (a.lowestIndicativeTotalMinor ?? -1));
    }

    res.json({
      query: {
        destination: q.destination,
        checkIn: q.checkIn,
        checkOut: q.checkOut,
        adults: q.adults,
        rooms: q.rooms,
        sort: q.sort,
      },
      availabilityStatus,
      pricingStatus,
      results,
      note: CHECKOUT_NOTICE,
    });
  });

  app.get("/api/v1/hotels/:hotelId/availability", async (req: SearchRequest, res) => {
    const hotelId = z.string().uuid().parse(req.params.hotelId);
    const q = hotelAvailabilityQuerySchema.parse(req.query);
    if (q.checkOut <= q.checkIn) {
      res.status(400).json({
        code: "INVALID_DATE_RANGE",
        message: "checkOut must be after checkIn.",
        requestId: req.requestId,
      });
      return;
    }

    const hotel = await repo.getHotelById(hotelId, q.adults, q.rooms);
    if (!hotel) {
      res.status(404).json({ code: "HOTEL_NOT_FOUND", message: "Published hotel not found.", requestId: req.requestId });
      return;
    }

    const { enriched, availabilityStatus, pricingStatus } = await enrichHotels(
      [hotel],
      q.checkIn,
      q.checkOut,
      q.rooms,
      grpcClients,
      logger,
      req.correlationId ?? req.requestId ?? randomUUID(),
    );

    res.json({
      checkIn: q.checkIn,
      checkOut: q.checkOut,
      adults: q.adults,
      rooms: q.rooms,
      availabilityStatus,
      pricingStatus,
      hotel: enriched[0],
      note: CHECKOUT_NOTICE,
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
