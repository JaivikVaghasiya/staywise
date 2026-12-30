import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const protoBase = path.resolve(__dirname, "../../../contracts/proto");

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().positive().default(8086),
  HOST: z.string().default("0.0.0.0"),
  DATABASE_URL: z.string().min(1),
  RABBITMQ_URL: z.string().min(1),
  RABBITMQ_EXCHANGE: z.string().default("staywise.events"),
  CATALOG_SERVICE_URL: z.string().url(),
  AVAILABILITY_GRPC_ADDR: z.string().default("availability-service:50051"),
  PRICING_GRPC_ADDR: z.string().default("pricing-service:50052"),
  PAYMENT_GRPC_ADDR: z.string().default("payment-service:50053"),
  AVAILABILITY_PROTO_PATH: z.string().default(path.join(protoBase, "availability/v1/availability.proto")),
  PRICING_PROTO_PATH: z.string().default(path.join(protoBase, "pricing/v1/pricing.proto")),
  PAYMENT_PROTO_PATH: z.string().default(path.join(protoBase, "payment/v1/payment.proto")),
  JWT_SECRET: z.string().min(16),
  JWT_ISSUER: z.string().default("staywise-identity"),
  JWT_AUDIENCE: z.string().default("staywise-api"),
  INTERNAL_SERVICE_TOKEN: z.string().min(16),
  GRPC_DEADLINE_MS: z.coerce.number().int().positive().default(3000),
  HOLD_TTL_SECONDS: z.coerce.number().int().positive().default(600),
  OUTBOX_POLL_INTERVAL_MS: z.coerce.number().int().positive().default(1000),
  RECOVERY_POLL_INTERVAL_MS: z.coerce.number().int().positive().default(10000),
  RECOVERY_STALE_SECONDS: z.coerce.number().int().positive().default(30),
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
