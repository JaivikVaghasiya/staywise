import pg from "pg";
import pino from "pino";
import { buildApp } from "./app.js";
import { SagaClients } from "./clients/saga-clients.js";
import { loadConfig } from "./config.js";
import { OutboxPublisher } from "./outbox/publisher.js";
import { BookingRepository } from "./repository/booking-repository.js";
import { CancellationSaga } from "./saga/cancellation-saga.js";
import { CheckoutSaga } from "./saga/checkout-saga.js";
import { SagaRecoveryWorker } from "./workers/recovery-worker.js";

async function main(): Promise<void> {
  const config = loadConfig();
  const logger = pino({
    level: config.LOG_LEVEL,
    redact: ["req.headers.authorization", "req.headers.x-internal-token", "body.paymentToken"],
  });
  const pool = new pg.Pool({ connectionString: config.DATABASE_URL });
  const repo = new BookingRepository(pool);
  const clients = new SagaClients(config);
  const checkoutSaga = new CheckoutSaga(repo, clients, config, logger);
  const cancellationSaga = new CancellationSaga(repo, clients, logger);
  const recoveryWorker = new SagaRecoveryWorker(
    repo,
    clients,
    config.RECOVERY_POLL_INTERVAL_MS,
    config.RECOVERY_STALE_SECONDS,
    logger,
  );
  const outboxPublisher = new OutboxPublisher(
    pool,
    config.RABBITMQ_URL,
    config.RABBITMQ_EXCHANGE,
    config.OUTBOX_POLL_INTERVAL_MS,
    logger,
  );

  const app = buildApp({
    config,
    logger,
    repo,
    checkoutSaga,
    cancellationSaga,
    checkReady: async () => {
      try {
        await repo.ping();
        return true;
      } catch {
        return false;
      }
    },
  });

  recoveryWorker.start();
  outboxPublisher.start();
  const server = app.listen(config.PORT, config.HOST, () => {
    logger.info({ port: config.PORT }, "booking-service listening");
  });

  const shutdown = (signal: string) => {
    logger.info({ signal }, "Shutting down booking-service");
    recoveryWorker.stop();
    server.close(async () => {
      clients.close();
      await outboxPublisher.stop().catch(() => undefined);
      await pool.end().catch(() => undefined);
      process.exit(0);
    });
  };

  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}

main().catch((err) => {
  console.error("Failed to start booking-service:", err);
  process.exit(1);
});
