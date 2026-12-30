import { z } from "zod";

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().positive().default(8080),
  HOST: z.string().default("0.0.0.0"),
  REDIS_URL: z.string().min(1),
  IDENTITY_SERVICE_URL: z.string().url(),
  CATALOG_SERVICE_URL: z.string().url(),
  SEARCH_SERVICE_URL: z.string().url(),
  AVAILABILITY_SERVICE_URL: z.string().url(),
  BOOKING_SERVICE_URL: z.string().url(),
  JWT_SECRET: z.string().min(16),
  JWT_ISSUER: z.string().default("staywise-identity"),
  JWT_AUDIENCE: z.string().default("staywise-api"),
  UPSTREAM_TIMEOUT_MS: z.coerce.number().int().positive().default(15000),
  RATE_LIMIT_MAX: z.coerce.number().int().positive().default(120),
  RATE_LIMIT_WINDOW_SECONDS: z.coerce.number().int().positive().default(60),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace"]).default("info"),
});

export type Config = z.infer<typeof envSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    throw new Error(`Invalid environment configuration: ${JSON.stringify(parsed.error.flatten().fieldErrors)}`);
  }
  return parsed.data;
}
