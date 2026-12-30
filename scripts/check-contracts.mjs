#!/usr/bin/env node
import { createRequire } from "node:module";
import { readdirSync, readFileSync, existsSync } from "node:fs";
import path from "node:path";

const root = process.cwd();
const require = createRequire(path.join(root, "services/availability-service/package.json"));
const protoLoader = require("@grpc/proto-loader");

const eventDir = path.join(root, "contracts/events");
const eventFiles = readdirSync(eventDir).filter((f) => f.endsWith(".json")).sort();
for (const file of eventFiles) {
  const raw = readFileSync(path.join(eventDir, file), "utf8");
  const parsed = JSON.parse(raw);
  if (!parsed.$schema || !parsed.title || parsed.type !== "object") {
    throw new Error(`Invalid JSON schema structure in ${file}`);
  }
}
console.log(`OK event schemas valid (${eventFiles.length})`);

const protos = [
  "contracts/proto/availability/v1/availability.proto",
  "contracts/proto/pricing/v1/pricing.proto",
  "contracts/proto/payment/v1/payment.proto",
];
for (const rel of protos) {
  const full = path.join(root, rel);
  if (!existsSync(full)) throw new Error(`Missing proto: ${rel}`);
  protoLoader.loadSync(full, { keepCase: true, longs: String, enums: Number, defaults: true, oneofs: true });
}
console.log(`OK proto contracts load cleanly (${protos.length})`);

const openapiSpecs = [
  "services/identity-service/openapi.yaml",
  "services/hotel-catalog-service/openapi.yaml",
  "services/search-service/openapi.yaml",
  "services/availability-service/openapi.yaml",
  "services/booking-service/openapi.yaml",
];
for (const rel of openapiSpecs) {
  const full = path.join(root, rel);
  if (!existsSync(full)) throw new Error(`Missing OpenAPI spec: ${rel}`);
  const text = readFileSync(full, "utf8");
  if (!text.includes("openapi:") || !text.includes("paths:")) {
    throw new Error(`Malformed OpenAPI spec: ${rel}`);
  }
}
console.log(`OK OpenAPI specs present (${openapiSpecs.length})`);

const compose = readFileSync(path.join(root, "docker-compose.yml"), "utf8");
const portLines = compose
  .split("\n")
  .map((line) => line.trim())
  .filter((line) => line.startsWith('- "') && line.includes(":"));
const nonLoopback = portLines.filter((line) => !line.startsWith('- "127.0.0.1:'));
if (nonLoopback.length > 0) {
  throw new Error(`Non-loopback host ports detected: ${nonLoopback.join(", ")}`);
}
console.log(`OK compose ports bound to 127.0.0.1 only (${portLines.length} bindings)`);
