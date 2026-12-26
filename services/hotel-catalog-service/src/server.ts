import pg from "pg";
import pino from "pino";
import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";
import { OutboxPublisher } from "./outbox/publisher.js";
import { CatalogRepository } from "./repository/catalog-repository.js";
import { CatalogService } from "./service/catalog-service.js";

async function main(): Promise<void> {
  const config = loadConfig();
  const logger = pino({
    level: config.LOG_LEVEL,
    redact: ["req.headers.authorization", "req.headers.cookie", "req.headers.x-internal-token"],
  });
  const pool = new pg.Pool({ connectionString: config.DATABASE_URL });
  const repo = new CatalogRepository(pool);
  const catalogService = new CatalogService(repo);
  const outboxPublisher = new OutboxPublisher(
    pool,
    config.RABBITMQ_URL,
    config.RABBITMQ_EXCHANGE,
    config.OUTBOX_POLL_INTERVAL_MS,
    config.OUTBOX_BATCH_SIZE,
    logger,
  );

  const app = buildApp({
    config,
    logger,
    catalogService,
    checkReady: async () => {
      try {
        await repo.ping();
        return true;
      } catch {
        return false;
      }
    },
  });

  outboxPublisher.start();

  const server = app.listen(config.PORT, config.HOST, () => {
    logger.info({ port: config.PORT }, "hotel-catalog-service listening");
  });

  const shutdown = (signal: string) => {
    logger.info({ signal }, "Shutting down hotel-catalog-service");
    server.close(async () => {
      await outboxPublisher.stop().catch(() => undefined);
      await pool.end().catch(() => undefined);
      process.exit(0);
    });
  };

  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}

main().catch((err) => {
  console.error("Failed to start hotel-catalog-service:", err);
  process.exit(1);
});
