import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const defaultProtoPath = path.resolve(__dirname, "../../../contracts/proto/availability/v1/availability.proto");

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  HTTP_PORT: z.coerce.number().int().positive().default(8083),
  GRPC_PORT: z.coerce.number().int().positive().default(50051),
  HOST: z.string().default("0.0.0.0"),
  DATABASE_URL: z.string().min(1),
  RABBITMQ_URL: z.string().min(1),
  RABBITMQ_EXCHANGE: z.string().default("staywise.events"),
  CATALOG_SERVICE_URL: z.string().url(),
  JWT_SECRET: z.string().min(16),
  JWT_ISSUER: z.string().default("staywise-identity"),
  JWT_AUDIENCE: z.string().default("staywise-api"),
  INTERNAL_SERVICE_TOKEN: z.string().min(16),
  DEFAULT_HOLD_TTL_SECONDS: z.coerce.number().int().positive().default(600),
  EXPIRY_POLL_INTERVAL_MS: z.coerce.number().int().positive().default(5000),
  OUTBOX_POLL_INTERVAL_MS: z.coerce.number().int().positive().default(1000),
  PROTO_PATH: z.string().default(defaultProtoPath),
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
