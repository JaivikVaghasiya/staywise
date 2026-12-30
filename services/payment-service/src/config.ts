import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const defaultProtoPath = path.resolve(__dirname, "../../../contracts/proto/payment/v1/payment.proto");

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  HTTP_PORT: z.coerce.number().int().positive().default(8085),
  GRPC_PORT: z.coerce.number().int().positive().default(50053),
  HOST: z.string().default("0.0.0.0"),
  DATABASE_URL: z.string().min(1),
  RABBITMQ_URL: z.string().min(1),
  RABBITMQ_EXCHANGE: z.string().default("staywise.events"),
  INTERNAL_SERVICE_TOKEN: z.string().min(16),
  OUTBOX_POLL_INTERVAL_MS: z.coerce.number().int().positive().default(1000),
  MOCK_TIMEOUT_DELAY_MS: z.coerce.number().int().positive().default(4500),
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
