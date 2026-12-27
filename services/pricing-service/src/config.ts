import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const defaultProtoPath = path.resolve(__dirname, "../../../contracts/proto/pricing/v1/pricing.proto");

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  HTTP_PORT: z.coerce.number().int().positive().default(8084),
  GRPC_PORT: z.coerce.number().int().positive().default(50052),
  HOST: z.string().default("0.0.0.0"),
  DATABASE_URL: z.string().min(1),
  INTERNAL_SERVICE_TOKEN: z.string().min(16),
  QUOTE_TTL_SECONDS: z.coerce.number().int().positive().default(900),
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
