import { context, propagation, trace } from "@opentelemetry/api";
import amqp, { type Channel, type ChannelModel, type ConsumeMessage } from "amqplib";
import type { Logger } from "pino";
import client from "prom-client";
import { z } from "zod";
import type { Config } from "../config.js";
import { registry } from "../metrics.js";
import type { NotificationRepository } from "../repository/notification-repository.js";

const notificationsTotal = new client.Counter({
  name: "staywise_notifications_total",
  help: "Total notifications processed by event type and outcome",
  labelNames: ["event_type", "outcome"] as const,
  registers: [registry],
});

const tracer = trace.getTracer("notification-service");

const RETRY_TIERS = [
  { suffix: "retry.5s", ttlMs: 5000 },
  { suffix: "retry.30s", ttlMs: 30000 },
  { suffix: "retry.120s", ttlMs: 120000 },
] as const;

const envelopeSchema = z.object({
  eventId: z.string().uuid(),
  eventType: z.string(),
  eventVersion: z.number().int(),
  occurredAt: z.string(),
  producer: z.string(),
  correlationId: z.string(),
  traceparent: z.string().nullable().optional(),
  data: z.record(z.unknown()),
});

const bookingDataSchema = z.object({
  bookingId: z.string().uuid(),
  userId: z.string().uuid(),
  hotelName: z.string().optional(),
  roomTypeName: z.string().optional(),
  checkIn: z.string(),
  checkOut: z.string(),
  rooms: z.number().int(),
  totalMinor: z.number().int().optional(),
  currency: z.string().optional(),
  refundableMinor: z.number().int().optional(),
  failureReason: z.string().nullable().optional(),
});

function formatEmail(eventType: string, data: z.infer<typeof bookingDataSchema>): { subject: string; bodyPreview: string } {
  const stay = `${data.hotelName || "your hotel"} (${data.checkIn} to ${data.checkOut})`;
  switch (eventType) {
    case "booking.confirmed":
      return {
        subject: `Booking Confirmed — ${data.hotelName || "StayWise"}`,
        bodyPreview: `Your reservation at ${stay} is confirmed (${data.currency ?? "INR"} ${((data.totalMinor ?? 0) / 100).toFixed(2)}).`,
      };
    case "booking.cancelled":
      return {
        subject: `Booking Cancelled — ${data.hotelName || "StayWise"}`,
        bodyPreview: `Your reservation at ${stay} is cancelled. Refund: ${data.currency ?? "INR"} ${((data.refundableMinor ?? 0) / 100).toFixed(2)}.`,
      };
    default:
      return {
        subject: `Booking Update — ${data.hotelName || "StayWise"}`,
        bodyPreview: `Your booking request for ${stay} could not be completed: ${data.failureReason ?? "Booking failed"}.`,
      };
  }
}

export class BookingEventConsumer {
  private conn: ChannelModel | null = null;
  private channel: Channel | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private stopped = false;
  private connected = false;

  constructor(
    private readonly config: Config,
    private readonly repo: NotificationRepository,
    private readonly logger: Logger,
  ) {}

  isConnected(): boolean {
    return this.connected;
  }

  start(): void {
    this.stopped = false;
    void this.connectLoop();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.connected = false;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    await this.channel?.close().catch(() => undefined);
    await this.conn?.close().catch(() => undefined);
    this.channel = null;
    this.conn = null;
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer) return;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.connectLoop();
    }, 3000);
  }

  private async connectLoop(): Promise<void> {
    if (this.stopped) return;
    try {
      const conn = await amqp.connect(this.config.RABBITMQ_URL);
      conn.on("error", (err) => this.logger.warn({ err }, "RabbitMQ connection error"));
      conn.on("close", () => {
        this.connected = false;
        this.conn = null;
        this.channel = null;
        this.scheduleReconnect();
      });

      const channel = await conn.createChannel();
      await channel.assertExchange(this.config.RABBITMQ_EXCHANGE, "topic", { durable: true });
      await channel.assertExchange(this.config.RABBITMQ_DLX, "direct", { durable: true });
      await channel.assertQueue(this.config.RABBITMQ_DLQ, { durable: true });
      await channel.bindQueue(this.config.RABBITMQ_DLQ, this.config.RABBITMQ_DLX, this.config.RABBITMQ_DLQ);

      for (const tier of RETRY_TIERS) {
        await channel.assertQueue(`${this.config.RABBITMQ_QUEUE}.${tier.suffix}`, {
          durable: true,
          arguments: {
            "x-message-ttl": tier.ttlMs,
            "x-dead-letter-exchange": "",
            "x-dead-letter-routing-key": this.config.RABBITMQ_QUEUE,
          },
        });
      }

      await channel.assertQueue(this.config.RABBITMQ_QUEUE, { durable: true });
      for (const key of ["booking.confirmed", "booking.cancelled", "booking.failed"]) {
        await channel.bindQueue(this.config.RABBITMQ_QUEUE, this.config.RABBITMQ_EXCHANGE, key);
      }
      await channel.prefetch(10);

      await channel.consume(this.config.RABBITMQ_QUEUE, (msg) => void this.handleMessage(channel, msg), {
        noAck: false,
      });

      this.conn = conn;
      this.channel = channel;
      this.connected = true;
      this.logger.info({ queue: this.config.RABBITMQ_QUEUE }, "BookingEventConsumer connected");
    } catch (err) {
      this.logger.warn({ err }, "RabbitMQ consumer connect failed; retrying");
      this.scheduleReconnect();
    }
  }

  private async handleMessage(channel: Channel, msg: ConsumeMessage | null): Promise<void> {
    if (!msg) return;
    let envelope;
    let data;
    try {
      envelope = envelopeSchema.parse(JSON.parse(msg.content.toString("utf8")));
      data = bookingDataSchema.parse(envelope.data);
    } catch (err) {
      this.logger.error({ err }, "Poison notification event routed directly to DLQ");
      channel.publish(this.config.RABBITMQ_DLX, this.config.RABBITMQ_DLQ, msg.content, {
        persistent: true,
        headers: { ...msg.properties.headers, "x-error": "invalid_payload" },
      });
      channel.ack(msg);
      return;
    }

    const headers = msg.properties.headers ?? {};
    const parentCtx = envelope.traceparent
      ? propagation.extract(context.active(), { traceparent: envelope.traceparent })
      : context.active();
    const span = tracer.startSpan(`consume ${envelope.eventType}`, undefined, parentCtx);
    span.setAttribute("staywise.event_id", envelope.eventId);
    span.setAttribute("staywise.booking_id", data.bookingId);
    try {
      if (headers["x-simulate-fail"] === true || headers["x-simulate-fail"] === "true") {
        throw new Error("Simulated transient notification failure");
      }
      const { subject, bodyPreview } = formatEmail(envelope.eventType, data);
      const sent = await this.repo.recordAndSend({
        eventId: envelope.eventId,
        eventType: envelope.eventType,
        correlationId: envelope.correlationId,
        data,
        subject,
        bodyPreview,
      });

      if (sent) {
        notificationsTotal.inc({ event_type: envelope.eventType, outcome: "sent" });
        // Simulated email sink: structured log only (no sensitive tokens/PII).
        this.logger.info(
          {
            channel: "EMAIL",
            eventId: envelope.eventId,
            eventType: envelope.eventType,
            bookingId: data.bookingId,
            correlationId: envelope.correlationId,
            subject,
          },
          "Simulated notification sent",
        );
      } else {
        notificationsTotal.inc({ event_type: envelope.eventType, outcome: "deduplicated" });
        this.logger.info({ eventId: envelope.eventId, bookingId: data.bookingId }, "Duplicate event deduplicated");
      }
      channel.ack(msg);
    } catch (err) {
      const retryCount = Number(headers["x-retry-count"] ?? 0) + 1;
      const errMsg = err instanceof Error ? err.message : String(err);

      if (retryCount > RETRY_TIERS.length) {
        notificationsTotal.inc({ event_type: envelope.eventType, outcome: "dlq" });
        this.logger.error({ err, eventId: envelope.eventId, retryCount }, "Max retries exceeded; routing to DLQ");
        channel.publish(this.config.RABBITMQ_DLX, this.config.RABBITMQ_DLQ, msg.content, {
          persistent: true,
          contentType: "application/json",
          headers: { ...headers, "x-retry-count": retryCount, "x-error": errMsg.slice(0, 300) },
        });
      } else {
        notificationsTotal.inc({ event_type: envelope.eventType, outcome: "retry" });
        const tier = RETRY_TIERS[retryCount - 1];
        const retryQueue = `${this.config.RABBITMQ_QUEUE}.${tier.suffix}`;
        this.logger.warn({ err, eventId: envelope.eventId, retryCount, retryQueue }, "Scheduling retry");
        channel.sendToQueue(retryQueue, msg.content, {
          persistent: true,
          contentType: "application/json",
          headers: { ...headers, "x-retry-count": retryCount },
        });
      }
      channel.ack(msg);
    } finally {
      span.end();
    }
  }
}
