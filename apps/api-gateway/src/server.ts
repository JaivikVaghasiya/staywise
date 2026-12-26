import { Redis } from "ioredis";
import pino from "pino";
import { buildGateway, type RateLimiter } from "./app.js";
import { loadConfig } from "./config.js";

function createRedisRateLimiter(redis: Redis, max: number, windowSeconds: number): RateLimiter {
  return {
    async allow(key: string) {
      const bucketKey = `rl:${key}`;
      const count = await redis.incr(bucketKey);
      if (count === 1) {
        await redis.expire(bucketKey, windowSeconds);
      }
      const ttl = await redis.ttl(bucketKey);
      return {
        allowed: count <= max,
        remaining: Math.max(0, max - count),
        resetSeconds: ttl > 0 ? ttl : windowSeconds,
      };
    },
  };
}

async function main(): Promise<void> {
  const config = loadConfig();
  const logger = pino({
    level: config.LOG_LEVEL,
    redact: ["req.headers.authorization", "req.headers.cookie", "req.headers.x-internal-token"],
  });
  const redis = new Redis(config.REDIS_URL, { lazyConnect: false, maxRetriesPerRequest: 2 });

  const app = buildGateway({
    config,
    logger,
    rateLimiter: createRedisRateLimiter(redis, config.RATE_LIMIT_MAX, config.RATE_LIMIT_WINDOW_SECONDS),
    checkReady: async () => {
      try {
        return (await redis.ping()) === "PONG";
      } catch {
        return false;
      }
    },
  });

  const server = app.listen(config.PORT, config.HOST, () => {
    logger.info({ port: config.PORT }, "api-gateway listening");
  });

  const shutdown = (signal: string) => {
    logger.info({ signal }, "Shutting down api-gateway");
    server.close(async () => {
      await redis.quit().catch(() => undefined);
      process.exit(0);
    });
  };

  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}

main().catch((err) => {
  console.error("Failed to start api-gateway:", err);
  process.exit(1);
});
