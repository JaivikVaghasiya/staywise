import express from "express";
import pg from "pg";
import pino from "pino";
import { loadConfig } from "./config.js";
import { BookingEventConsumer } from "./messaging/booking-consumer.js";
import { metricsHandler, metricsMiddleware } from "./metrics.js";
import { NotificationRepository } from "./repository/notification-repository.js";

async function main(): Promise<void> {
  const config = loadConfig();
  const logger = pino({ level: config.LOG_LEVEL });
  const pool = new pg.Pool({ connectionString: config.DATABASE_URL });
  const repo = new NotificationRepository(pool);
  const consumer = new BookingEventConsumer(config, repo, logger);

  const app = express();
  app.disable("x-powered-by");
  app.use(metricsMiddleware);
  app.get("/metrics", metricsHandler);
  app.get("/health/live", (_req, res) => res.json({ status: "ok", service: "notification-service" }));
  app.get("/health/ready", async (_req, res) => {
    try {
      await repo.ping();
      if (!consumer.isConnected()) {
        res.status(503).json({ status: "not_ready", service: "notification-service" });
        return;
      }
      res.json({ status: "ready", service: "notification-service" });
    } catch {
      res.status(503).json({ status: "not_ready", service: "notification-service" });
    }
  });

  consumer.start();
  const server = app.listen(config.PORT, config.HOST, () => {
    logger.info({ port: config.PORT }, "notification-service listening");
  });

  const shutdown = (signal: string) => {
    logger.info({ signal }, "Shutting down notification-service");
    server.close(async () => {
      await consumer.stop().catch(() => undefined);
      await pool.end().catch(() => undefined);
      process.exit(0);
    });
  };

  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}

main().catch((err) => {
  console.error("Failed to start notification-service:", err);
  process.exit(1);
});
