import { randomUUID } from "node:crypto";
import express, { type Express, type NextFunction, type Request, type Response } from "express";
import { jwtVerify } from "jose";
import type { Logger } from "pino";
import type { Config } from "./config.js";
import { metricsHandler, metricsMiddleware } from "./metrics.js";

export interface RateLimiter {
  allow(key: string): Promise<{ allowed: boolean; remaining: number; resetSeconds: number }>;
}

export interface GatewayDeps {
  config: Config;
  logger: Logger;
  rateLimiter: RateLimiter;
  checkReady: () => Promise<boolean>;
}

interface RequestWithId extends Request {
  requestId?: string;
  correlationId?: string;
}

export function buildGateway({ config, logger, rateLimiter, checkReady }: GatewayDeps): Express {
  const app = express();
  const jwtKey = new TextEncoder().encode(config.JWT_SECRET);

  app.disable("x-powered-by");
  app.use(express.json({ limit: "1mb" }));
  app.use(metricsMiddleware);
  app.get("/metrics", metricsHandler);

  app.use(async (req: RequestWithId, res: Response, next: NextFunction) => {
    const reqIdHeader = req.headers["x-request-id"];
    const corrHeader = req.headers["x-correlation-id"];
    const reqId = typeof reqIdHeader === "string" && reqIdHeader.length > 0 ? reqIdHeader : randomUUID();
    const corrId = typeof corrHeader === "string" && corrHeader.length > 0 ? corrHeader : reqId;

    req.requestId = reqId;
    req.correlationId = corrId;
    res.setHeader("x-request-id", reqId);
    res.setHeader("x-correlation-id", corrId);

    const pathname = req.path;
    if (pathname === "/internal" || pathname.startsWith("/internal/")) {
      res.status(404).json({ code: "NOT_FOUND", message: "Route not found.", requestId: reqId });
      return;
    }

    if (pathname.startsWith("/health/")) {
      next();
      return;
    }

    try {
      const clientKey = req.ip ?? req.socket.remoteAddress ?? "unknown";
      const result = await rateLimiter.allow(clientKey);
      res.setHeader("x-ratelimit-remaining", String(result.remaining));
      if (!result.allowed) {
        res.setHeader("retry-after", String(result.resetSeconds));
        res.status(429).json({
          code: "RATE_LIMIT_EXCEEDED",
          message: "Too many requests. Please retry later.",
          requestId: reqId,
        });
        return;
      }
    } catch (err) {
      // Fail open on transient Redis blips so rate-limit outages do not drop all traffic.
      logger.warn({ err, requestId: reqId }, "Rate limiter unavailable; allowing request");
    }

    next();
  });

  async function requireJwt(req: RequestWithId, res: Response, next: NextFunction): Promise<void> {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      res.status(401).json({
        code: "UNAUTHORIZED",
        message: "Missing or invalid authorization header.",
        requestId: req.requestId,
      });
      return;
    }
    const token = authHeader.slice("Bearer ".length).trim();
    try {
      await jwtVerify(token, jwtKey, {
        issuer: config.JWT_ISSUER,
        audience: config.JWT_AUDIENCE,
      });
      next();
    } catch {
      res.status(401).json({
        code: "INVALID_TOKEN",
        message: "Access token is invalid or expired.",
        requestId: req.requestId,
      });
    }
  }

  function proxy(baseUrl: string) {
    return async (req: RequestWithId, res: Response): Promise<void> => {
      const targetUrl = new URL(req.originalUrl, baseUrl);
      const headers = new Headers();
      headers.set("x-request-id", req.requestId ?? randomUUID());
      headers.set("x-correlation-id", req.correlationId ?? req.requestId ?? randomUUID());

      if (typeof req.headers.authorization === "string") {
        headers.set("authorization", req.headers.authorization);
      }
      if (typeof req.headers["idempotency-key"] === "string") {
        headers.set("idempotency-key", req.headers["idempotency-key"]);
      }
      if (typeof req.headers["content-type"] === "string") {
        headers.set("content-type", req.headers["content-type"]);
      }
      if (typeof req.headers.accept === "string") {
        headers.set("accept", req.headers.accept);
      }

      const hasBody = req.method !== "GET" && req.method !== "HEAD" && req.body !== undefined;
      const body = hasBody ? JSON.stringify(req.body) : undefined;
      if (hasBody && !headers.has("content-type")) {
        headers.set("content-type", "application/json");
      }

      let upstreamRes: Response | globalThis.Response;
      try {
        upstreamRes = await fetch(targetUrl, {
          method: req.method,
          headers,
          body,
          signal: AbortSignal.timeout(config.UPSTREAM_TIMEOUT_MS),
        });
      } catch (err) {
        const isTimeout = err instanceof Error && err.name === "TimeoutError";
        logger.error({ err, upstream: baseUrl, path: req.originalUrl, requestId: req.requestId }, "Upstream request failed");
        res.status(isTimeout ? 504 : 502).json({
          code: isTimeout ? "UPSTREAM_TIMEOUT" : "UPSTREAM_UNAVAILABLE",
          message: isTimeout ? "Upstream service timed out." : "Upstream service is unavailable.",
          requestId: req.requestId,
        });
        return;
      }

      if (upstreamRes.status === 204) {
        res.status(204).end();
        return;
      }
      const contentType = upstreamRes.headers.get("content-type");
      if (contentType) {
        res.setHeader("content-type", contentType);
      }
      const text = await upstreamRes.text();
      res.status(upstreamRes.status).send(text);
    };
  }

  app.get("/health/live", (_req, res) => {
    res.json({ status: "ok", service: "api-gateway" });
  });

  app.get("/health/ready", async (_req, res) => {
    const ready = await checkReady();
    if (!ready) {
      res.status(503).json({ status: "not_ready", service: "api-gateway" });
      return;
    }
    res.json({ status: "ready", service: "api-gateway" });
  });

  const identityProxy = proxy(config.IDENTITY_SERVICE_URL);
  app.post("/api/v1/auth/register", identityProxy);
  app.post("/api/v1/auth/login", identityProxy);
  app.post("/api/v1/auth/refresh", identityProxy);
  app.post("/api/v1/auth/logout", identityProxy);
  app.get("/api/v1/users/me", requireJwt, identityProxy);

  const searchProxy = proxy(config.SEARCH_SERVICE_URL);
  // Register before /api/v1/hotels/:hotelId so "search" is not matched as a hotelId param.
  app.get("/api/v1/hotels/search", searchProxy);
  app.get("/api/v1/hotels/:hotelId/availability", searchProxy);

  const catalogProxy = proxy(config.CATALOG_SERVICE_URL);
  const availabilityProxy = proxy(config.AVAILABILITY_SERVICE_URL);
  app.put("/api/v1/hotels/:hotelId/room-types/:roomTypeId/inventory", requireJwt, availabilityProxy);
  app.get("/api/v1/hotels/:hotelId/room-types/:roomTypeId/inventory", requireJwt, availabilityProxy);
  app.get("/api/v1/hotels/:hotelId", catalogProxy);
  app.post("/api/v1/hotels", requireJwt, catalogProxy);
  app.patch("/api/v1/hotels/:hotelId", requireJwt, catalogProxy);
  app.post("/api/v1/hotels/:hotelId/publish", requireJwt, catalogProxy);
  app.post("/api/v1/hotels/:hotelId/room-types", requireJwt, catalogProxy);
  app.patch("/api/v1/hotels/:hotelId/room-types/:roomTypeId", requireJwt, catalogProxy);

  const bookingProxy = proxy(config.BOOKING_SERVICE_URL);
  app.post("/api/v1/bookings", requireJwt, bookingProxy);
  app.get("/api/v1/users/me/bookings", requireJwt, bookingProxy);
  app.get("/api/v1/bookings/:bookingId", requireJwt, bookingProxy);
  app.post("/api/v1/bookings/:bookingId/cancel", requireJwt, bookingProxy);

  app.use((req: RequestWithId, res: Response) => {
    res.status(404).json({
      code: "NOT_FOUND",
      message: "Route not found.",
      requestId: req.requestId,
    });
  });

  app.use((err: Error & { status?: number; type?: string }, req: RequestWithId, res: Response, _next: NextFunction) => {
    if (err.type === "entity.parse.failed" || err.status === 400) {
      res.status(400).json({ code: "BAD_REQUEST", message: "Invalid JSON payload.", requestId: req.requestId });
      return;
    }
    if (err.type === "entity.too.large" || err.status === 413) {
      res.status(413).json({ code: "PAYLOAD_TOO_LARGE", message: "Request body too large.", requestId: req.requestId });
      return;
    }
    logger.error({ err, requestId: req.requestId }, "Unhandled gateway error");
    res.status(500).json({ code: "INTERNAL_ERROR", message: "An unexpected error occurred.", requestId: req.requestId });
  });

  return app;
}
