import { randomUUID } from "node:crypto";
import express, { type Express, type NextFunction, type Request, type Response } from "express";
import type { Logger } from "pino";
import { z } from "zod";
import type { Config } from "./config.js";
import { metricsHandler, metricsMiddleware } from "./metrics.js";
import { AppError } from "./domain/types.js";
import { verifyAccessToken } from "./security/tokens.js";
import type { AuthService } from "./service/auth-service.js";

const registerSchema = z.object({
  email: z.string().email().max(255),
  password: z.string().min(8).max(128),
  fullName: z.string().min(1).max(150),
  role: z.enum(["GUEST", "HOTEL_MANAGER"]).default("GUEST"),
});

const loginSchema = z.object({
  email: z.string().email().max(255),
  password: z.string().min(1).max(128),
});

const refreshSchema = z.object({
  refreshToken: z.string().min(16).max(512),
});

interface RequestWithId extends Request {
  requestId?: string;
}

export interface AppDeps {
  config: Config;
  logger: Logger;
  authService: AuthService;
  checkReady: () => Promise<boolean>;
}

export function buildApp({ config, logger, authService, checkReady }: AppDeps): Express {
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "1mb" }));
  app.use(metricsMiddleware);
  app.get("/metrics", metricsHandler);

  app.use((req: RequestWithId, res: Response, next: NextFunction) => {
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
    res.json({ status: "ok", service: "identity-service" });
  });

  app.get("/health/ready", async (_req, res) => {
    const ready = await checkReady();
    if (!ready) {
      res.status(503).json({ status: "not_ready", service: "identity-service" });
      return;
    }
    res.json({ status: "ready", service: "identity-service" });
  });

  app.post("/api/v1/auth/register", async (req, res) => {
    const body = registerSchema.parse(req.body);
    const result = await authService.register(body);
    res.status(201).json(result);
  });

  app.post("/api/v1/auth/login", async (req, res) => {
    const body = loginSchema.parse(req.body);
    const result = await authService.login(body);
    res.json(result);
  });

  app.post("/api/v1/auth/refresh", async (req, res) => {
    const body = refreshSchema.parse(req.body);
    const result = await authService.refresh(body.refreshToken);
    res.json(result);
  });

  app.post("/api/v1/auth/logout", async (req, res) => {
    const body = refreshSchema.parse(req.body);
    await authService.logout(body.refreshToken);
    res.status(204).end();
  });

  app.get("/api/v1/users/me", async (req, res) => {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      throw new AppError(401, "UNAUTHORIZED", "Missing or invalid authorization header.");
    }
    const token = authHeader.slice("Bearer ".length).trim();
    let claims;
    try {
      claims = await verifyAccessToken(token, {
        secret: config.JWT_SECRET,
        issuer: config.JWT_ISSUER,
        audience: config.JWT_AUDIENCE,
      });
    } catch {
      throw new AppError(401, "INVALID_TOKEN", "Access token is invalid or expired.");
    }
    const user = await authService.getCurrentUser(claims.sub);
    res.json({ user });
  });

  app.use((req: RequestWithId, res: Response) => {
    res.status(404).json({ code: "NOT_FOUND", message: "Route not found.", requestId: req.requestId });
  });

  app.use((err: Error & { status?: number; type?: string }, req: RequestWithId, res: Response, _next: NextFunction) => {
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
    res.status(500).json({
      code: "INTERNAL_ERROR",
      message: "An unexpected error occurred.",
      requestId: req.requestId,
    });
  });

  return app;
}
