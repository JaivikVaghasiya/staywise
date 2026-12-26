import { z } from "zod";

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().positive().default(8082),
  HOST: z.string().default("0.0.0.0"),
  DATABASE_URL: z.string().min(1),
  RABBITMQ_URL: z.string().min(1),
  RABBITMQ_EXCHANGE: z.string().default("staywise.events"),
  RABBITMQ_DLX: z.string().default("staywise.dlx"),
  RABBITMQ_QUEUE: z.string().default("search.catalog-events"),
  RABBITMQ_RETRY_QUEUE: z.string().default("search.catalog-events.retry"),
  RABBITMQ_DLQ: z.string().default("search.catalog-events.dlq"),
  RABBITMQ_MAX_RETRIES: z.coerce.number().int().positive().default(5),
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
