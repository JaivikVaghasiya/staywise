import pg from "pg";
import pino from "pino";
import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";
import { IdentityRepository } from "./repository/identity-repository.js";
import { AuthService } from "./service/auth-service.js";

async function main(): Promise<void> {
  const config = loadConfig();
  const logger = pino({
    level: config.LOG_LEVEL,
    redact: ["req.headers.authorization", "req.headers.cookie", "body.password", "body.refreshToken"],
  });
  const pool = new pg.Pool({ connectionString: config.DATABASE_URL });
  const repo = new IdentityRepository(pool);
  const authService = new AuthService(repo, config);

  const app = buildApp({
    config,
    logger,
    authService,
    checkReady: async () => {
      try {
        await pool.query("SELECT 1");
        return true;
      } catch {
        return false;
      }
    },
  });

  const server = app.listen(config.PORT, config.HOST, () => {
    logger.info({ port: config.PORT }, "identity-service listening");
  });

  const shutdown = (signal: string) => {
    logger.info({ signal }, "Shutting down identity-service");
    server.close(async () => {
      await pool.end().catch(() => undefined);
      process.exit(0);
    });
  };

  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}

main().catch((err) => {
  console.error("Failed to start identity-service:", err);
  process.exit(1);
});
