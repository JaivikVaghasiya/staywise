import * as grpc from "@grpc/grpc-js";
import pg from "pg";
import pino from "pino";
import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";
import { createGrpcServer } from "./grpc/server.js";
import { PricingRepository } from "./repository/pricing-repository.js";

async function main(): Promise<void> {
  const config = loadConfig();
  const logger = pino({
    level: config.LOG_LEVEL,
    redact: ["req.headers.x-internal-token"],
  });
  const pool = new pg.Pool({ connectionString: config.DATABASE_URL });
  const repo = new PricingRepository(pool);

  let grpcReady = false;
  const grpcServer = createGrpcServer(config, repo, logger);
  await new Promise<void>((resolve, reject) => {
    grpcServer.bindAsync(
      `${config.HOST}:${config.GRPC_PORT}`,
      grpc.ServerCredentials.createInsecure(),
      (err) => {
        if (err) return reject(err);
        grpcReady = true;
        logger.info({ port: config.GRPC_PORT }, "pricing-service gRPC listening");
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

  const httpServer = app.listen(config.HTTP_PORT, config.HOST, () => {
    logger.info({ port: config.HTTP_PORT }, "pricing-service HTTP listening");
  });

  const shutdown = (signal: string) => {
    logger.info({ signal }, "Shutting down pricing-service");
    grpcReady = false;
    grpcServer.tryShutdown(() => {
      httpServer.close(async () => {
        await pool.end().catch(() => undefined);
        process.exit(0);
      });
    });
  };

  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}

main().catch((err) => {
  console.error("Failed to start pricing-service:", err);
  process.exit(1);
});
