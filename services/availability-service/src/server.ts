import * as grpc from "@grpc/grpc-js";
import pg from "pg";
import pino from "pino";
import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";
import { createGrpcServer } from "./grpc/server.js";
import { OutboxPublisher } from "./outbox/publisher.js";
import { AvailabilityRepository } from "./repository/availability-repository.js";
import { ExpiryWorker } from "./workers/expiry-worker.js";

async function main(): Promise<void> {
  const config = loadConfig();
  const logger = pino({
    level: config.LOG_LEVEL,
    redact: ["req.headers.authorization", "req.headers.x-internal-token"],
  });
  const pool = new pg.Pool({ connectionString: config.DATABASE_URL });
  const repo = new AvailabilityRepository(pool);
  const expiryWorker = new ExpiryWorker(repo, config.EXPIRY_POLL_INTERVAL_MS, logger);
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
        logger.info({ port: config.GRPC_PORT }, "availability-service gRPC listening");
        resolve();
      },
    );
  });

  const app = buildApp({
    config,
    logger,
    repo,
    checkReady: async () => {
      try {
        await repo.ping();
        return grpcReady;
      } catch {
        return false;
      }
    },
  });

  expiryWorker.start();
  outboxPublisher.start();

  const httpServer = app.listen(config.HTTP_PORT, config.HOST, () => {
    logger.info({ port: config.HTTP_PORT }, "availability-service HTTP listening");
  });

  const shutdown = (signal: string) => {
    logger.info({ signal }, "Shutting down availability-service");
    expiryWorker.stop();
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
  console.error("Failed to start availability-service:", err);
  process.exit(1);
});
