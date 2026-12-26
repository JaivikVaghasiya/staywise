import amqp, { type Channel, type ChannelModel, type ConsumeMessage } from "amqplib";
import type { Logger } from "pino";
import { z } from "zod";
import type { Config } from "../config.js";
import type { SearchRepository } from "../repository/search-repository.js";

const envelopeSchema = z.object({
  eventId: z.string().uuid(),
  eventType: z.string(),
  eventVersion: z.number().int(),
  occurredAt: z.string(),
  producer: z.string(),
  correlationId: z.string(),
  data: z.record(z.unknown()),
});

const hotelDataSchema = z.object({
  hotelId: z.string().uuid(),
  name: z.string(),
  description: z.string().optional(),
  propertyType: z.string(),
  city: z.string(),
  state: z.string().optional(),
  country: z.string(),
  addressLine: z.string(),
  postalCode: z.string().optional(),
  starRating: z.number().int(),
  amenities: z.array(z.string()),
  imageUrls: z.array(z.string()),
  cancellationFreeHours: z.number().int(),
  status: z.string(),
  publishedAt: z.string().nullable().optional(),
});

const roomTypeDataSchema = z.object({
  roomTypeId: z.string().uuid(),
  hotelId: z.string().uuid(),
  name: z.string(),
  description: z.string().optional(),
  maxAdults: z.number().int(),
  maxChildren: z.number().int(),
  bedType: z.string().optional(),
  amenities: z.array(z.string()),
  imageUrls: z.array(z.string()),
  status: z.string(),
});

export class CatalogEventConsumer {
  private conn: ChannelModel | null = null;
  private channel: Channel | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private stopped = false;
  private connected = false;

  constructor(
    private readonly config: Config,
    private readonly repo: SearchRepository,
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
    const ch = this.channel;
    const conn = this.conn;
    this.channel = null;
    this.conn = null;
    await ch?.close().catch(() => undefined);
    await conn?.close().catch(() => undefined);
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
      conn.on("error", (err) => this.logger.warn({ err }, "RabbitMQ consumer connection error"));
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
      await channel.assertQueue(this.config.RABBITMQ_RETRY_QUEUE, {
        durable: true,
        arguments: {
          "x-message-ttl": 5000,
          "x-dead-letter-exchange": "",
          "x-dead-letter-routing-key": this.config.RABBITMQ_QUEUE,
        },
      });
      await channel.assertQueue(this.config.RABBITMQ_QUEUE, { durable: true });
      await channel.bindQueue(this.config.RABBITMQ_QUEUE, this.config.RABBITMQ_EXCHANGE, "catalog.#");
      await channel.prefetch(10);

      await channel.consume(this.config.RABBITMQ_QUEUE, (msg) => void this.handleMessage(channel, msg), {
        noAck: false,
      });

      this.conn = conn;
      this.channel = channel;
      this.connected = true;
      this.logger.info({ queue: this.config.RABBITMQ_QUEUE }, "CatalogEventConsumer connected");
    } catch (err) {
      this.logger.warn({ err }, "RabbitMQ consumer connect failed; retrying");
      this.scheduleReconnect();
    }
  }

  private async handleMessage(channel: Channel, msg: ConsumeMessage | null): Promise<void> {
    if (!msg) return;
    let envelope;
    try {
      const parsed = JSON.parse(msg.content.toString("utf8"));
      envelope = envelopeSchema.parse(parsed);
    } catch (err) {
      this.logger.error({ err }, "Poison message sent directly to DLQ");
      channel.publish(this.config.RABBITMQ_DLX, this.config.RABBITMQ_DLQ, msg.content, {
        persistent: true,
        headers: { ...msg.properties.headers, "x-error": "invalid_envelope" },
      });
      channel.ack(msg);
      return;
    }

    try {
      let applied = false;
      if (envelope.eventType === "catalog.hotel.published" || envelope.eventType === "catalog.hotel.updated") {
        const data = hotelDataSchema.parse(envelope.data);
        applied = await this.repo.applyHotelEvent(envelope.eventId, envelope.eventType, data);
      } else if (envelope.eventType === "catalog.room_type.created" || envelope.eventType === "catalog.room_type.updated") {
        const data = roomTypeDataSchema.parse(envelope.data);
        applied = await this.repo.applyRoomTypeEvent(envelope.eventId, envelope.eventType, data);
      } else {
        this.logger.info({ eventId: envelope.eventId, eventType: envelope.eventType }, "Ignoring unknown catalog event");
      }

      this.logger.info(
        {
          eventId: envelope.eventId,
          eventType: envelope.eventType,
          correlationId: envelope.correlationId,
          deduplicated: !applied,
        },
        "Processed catalog event",
      );
      channel.ack(msg);
    } catch (err) {
      const headers = msg.properties.headers ?? {};
      const retryCount = Number(headers["x-retry-count"] ?? 0) + 1;
      const errMsg = err instanceof Error ? err.message : String(err);

      if (retryCount > this.config.RABBITMQ_MAX_RETRIES) {
        this.logger.error({ err, eventId: envelope.eventId, retryCount }, "Max retries exceeded; routing to DLQ");
        channel.publish(this.config.RABBITMQ_DLX, this.config.RABBITMQ_DLQ, msg.content, {
          persistent: true,
          contentType: "application/json",
          headers: { ...headers, "x-retry-count": retryCount, "x-error": errMsg.slice(0, 300) },
        });
      } else {
        this.logger.warn({ err, eventId: envelope.eventId, retryCount }, "Retrying catalog event via retry queue");
        channel.sendToQueue(this.config.RABBITMQ_RETRY_QUEUE, msg.content, {
          persistent: true,
          contentType: "application/json",
          headers: { ...headers, "x-retry-count": retryCount },
        });
      }
      channel.ack(msg);
    }
  }
}
