import * as grpc from "@grpc/grpc-js";
import express from "express";
import pg from "pg";
import pino from "pino";
import { loadConfig } from "./config.js";
import { createGrpcServer } from "./grpc/server.js";
import { metricsHandler, metricsMiddleware } from "./metrics.js";
import { OutboxPublisher } from "./outbox/publisher.js";
import { PaymentRepository } from "./repository/payment-repository.js";

async function main(): Promise<void> {
  const config = loadConfig();
  const logger = pino({
    level: config.LOG_LEVEL,
    redact: ["payment_token", "req.headers.x-internal-token"],
  });
  const pool = new pg.Pool({ connectionString: config.DATABASE_URL });
  const repo = new PaymentRepository(pool);
  const outboxPublisher = new OutboxPublisher(
    pool,
    config.RABBITMQ_URL,
    config.RABBITMQ_EXCHANGE,
    config.OUTBOX_POLL_INTERVAL_MS,
    logger,
  );

  let grpcReady = false;
  const grpcServer = createGrpcServer(config, repo, logger);
  await new Promise<void>((resolve, reject) => {
    grpcServer.bindAsync(
      `${config.HOST}:${config.GRPC_PORT}`,
      grpc.ServerCredentials.createInsecure(),
      (err) => {
        if (err) return reject(err);
        grpcReady = true;
        logger.info({ port: config.GRPC_PORT }, "payment-service gRPC listening");
        resolve();
      },
    );
  });

  const app = express();
  app.disable("x-powered-by");
  app.use(metricsMiddleware);
  app.get("/metrics", metricsHandler);
  app.get("/health/live", (_req, res) => res.json({ status: "ok", service: "payment-service" }));
  app.get("/health/ready", async (_req, res) => {
    try {
      await repo.ping();
      if (!grpcReady) {
        res.status(503).json({ status: "not_ready", service: "payment-service" });
        return;
      }
      res.json({ status: "ready", service: "payment-service" });
    } catch {
      res.status(503).json({ status: "not_ready", service: "payment-service" });
    }
  });

  outboxPublisher.start();
  const httpServer = app.listen(config.HTTP_PORT, config.HOST, () => {
    logger.info({ port: config.HTTP_PORT }, "payment-service HTTP listening");
  });

  const shutdown = (signal: string) => {
    logger.info({ signal }, "Shutting down payment-service");
    grpcReady = false;
    grpcServer.tryShutdown(() => {
      httpServer.close(async () => {
        await outboxPublisher.stop().catch(() => undefined);
        await pool.end().catch(() => undefined);
        process.exit(0);
      });
    });
  };

  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}

main().catch((err) => {
  console.error("Failed to start payment-service:", err);
  process.exit(1);
});
