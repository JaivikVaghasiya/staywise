import pg from "pg";
import pino from "pino";
import { buildApp } from "./app.js";
import { SearchGrpcClients } from "./clients/grpc-clients.js";
import { loadConfig } from "./config.js";
import { CatalogEventConsumer } from "./messaging/catalog-consumer.js";
import { SearchRepository } from "./repository/search-repository.js";

async function main(): Promise<void> {
  const config = loadConfig();
  const logger = pino({ level: config.LOG_LEVEL });
  const pool = new pg.Pool({ connectionString: config.DATABASE_URL });
  const repo = new SearchRepository(pool);
  const grpcClients = new SearchGrpcClients(config);
  const consumer = new CatalogEventConsumer(config, repo, logger);

  const app = buildApp({
    logger,
    repo,
    grpcClients,
    checkReady: async () => {
      try {
        await repo.ping();
        return consumer.isConnected();
      } catch {
        return false;
      }
    },
  });

  consumer.start();

  const server = app.listen(config.PORT, config.HOST, () => {
    logger.info({ port: config.PORT }, "search-service listening");
  });

  const shutdown = (signal: string) => {
    logger.info({ signal }, "Shutting down search-service");
    server.close(async () => {
      grpcClients.close();
      await consumer.stop().catch(() => undefined);
      await pool.end().catch(() => undefined);
      process.exit(0);
    });
  };

  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}

main().catch((err) => {
  console.error("Failed to start search-service:", err);
  process.exit(1);
});
