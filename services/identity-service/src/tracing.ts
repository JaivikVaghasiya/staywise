import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { AmqplibInstrumentation } from "@opentelemetry/instrumentation-amqplib";
import { ExpressInstrumentation } from "@opentelemetry/instrumentation-express";
import { GrpcInstrumentation } from "@opentelemetry/instrumentation-grpc";
import { HttpInstrumentation } from "@opentelemetry/instrumentation-http";
import { PgInstrumentation } from "@opentelemetry/instrumentation-pg";
import { UndiciInstrumentation } from "@opentelemetry/instrumentation-undici";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { NodeSDK } from "@opentelemetry/sdk-node";

const otlpUrl = process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
if (otlpUrl) {
  const serviceName = process.env.OTEL_SERVICE_NAME ?? "staywise-service";
  const sdk = new NodeSDK({
    resource: resourceFromAttributes({ "service.name": serviceName }),
    traceExporter: new OTLPTraceExporter({ url: otlpUrl }),
    instrumentations: [
      new HttpInstrumentation({
        ignoreIncomingRequestHook: (req) => req.url === "/health/live" || req.url === "/health/ready" || req.url === "/metrics",
      }),
      new ExpressInstrumentation(),
      new UndiciInstrumentation(),
      new GrpcInstrumentation(),
      new PgInstrumentation(),
      new AmqplibInstrumentation(),
    ],
  });

  sdk.start();
  const shutdown = () => {
    void sdk.shutdown().catch(() => undefined);
  };
  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);
}
