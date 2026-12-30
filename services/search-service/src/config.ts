import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const defaultAvailProto = path.resolve(__dirname, "../../../contracts/proto/availability/v1/availability.proto");
const defaultPricingProto = path.resolve(__dirname, "../../../contracts/proto/pricing/v1/pricing.proto");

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
  AVAILABILITY_GRPC_ADDR: z.string().default("availability-service:50051"),
  PRICING_GRPC_ADDR: z.string().default("pricing-service:50052"),
  AVAILABILITY_PROTO_PATH: z.string().default(defaultAvailProto),
  PRICING_PROTO_PATH: z.string().default(defaultPricingProto),
  INTERNAL_SERVICE_TOKEN: z.string().min(16),
  GRPC_DEADLINE_MS: z.coerce.number().int().positive().default(2000),
  BREAKER_FAILURE_THRESHOLD: z.coerce.number().int().positive().default(3),
  BREAKER_RESET_TIMEOUT_MS: z.coerce.number().int().positive().default(15000),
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
