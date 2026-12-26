import amqp, { type ChannelModel, type ConfirmChannel } from "amqplib";
import type pg from "pg";
import type { Logger } from "pino";

interface OutboxRow {
  id: string;
  event_type: string;
  event_version: number;
  routing_key: string;
  correlation_id: string;
  payload: Record<string, unknown>;
  attempts: number;
}

export class OutboxPublisher {
  private conn: ChannelModel | null = null;
  private channel: ConfirmChannel | null = null;
  private timer: NodeJS.Timeout | null = null;
  private polling = false;
  private stopped = false;

  constructor(
    private readonly pool: pg.Pool,
    private readonly rabbitUrl: string,
    private readonly exchange: string,
    private readonly pollIntervalMs: number,
    private readonly batchSize: number,
    private readonly logger: Logger,
  ) {}

  start(): void {
    this.stopped = false;
    void this.tick();
    this.timer = setInterval(() => void this.tick(), this.pollIntervalMs);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    await this.closeConnection();
  }

  private async ensureChannel(): Promise<ConfirmChannel> {
    if (this.channel) return this.channel;
    const conn = await amqp.connect(this.rabbitUrl);
    conn.on("error", (err) => {
      this.logger.warn({ err }, "RabbitMQ connection error");
    });
    conn.on("close", () => {
      this.conn = null;
      this.channel = null;
    });
    const channel = await conn.createConfirmChannel();
    await channel.assertExchange(this.exchange, "topic", { durable: true });
    this.conn = conn;
    this.channel = channel;
    return channel;
  }

  private async closeConnection(): Promise<void> {
    const ch = this.channel;
    const conn = this.conn;
    this.channel = null;
    this.conn = null;
    await ch?.close().catch(() => undefined);
    await conn?.close().catch(() => undefined);
  }

  private async tick(): Promise<void> {
    if (this.stopped || this.polling) return;
    this.polling = true;
    try {
      await this.flushBatch();
    } catch (err) {
      this.logger.warn({ err }, "Outbox poll failed; will retry");
      await this.closeConnection();
    } finally {
      this.polling = false;
    }
  }

  private async flushBatch(): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const res = await client.query<OutboxRow>(
        `SELECT id, event_type, event_version, routing_key, correlation_id, payload, attempts
         FROM outbox_events
         WHERE published_at IS NULL AND next_attempt_at <= NOW()
         ORDER BY created_at ASC
         LIMIT $1
         FOR UPDATE SKIP LOCKED`,
        [this.batchSize],
      );

      if (!res.rowCount) {
        await client.query("COMMIT");
        return;
      }

      const channel = await this.ensureChannel();
      for (const row of res.rows) {
        const body = Buffer.from(JSON.stringify(row.payload));
        try {
          await new Promise<void>((resolve, reject) => {
            channel.publish(
              this.exchange,
              row.routing_key,
              body,
              {
                persistent: true,
                contentType: "application/json",
                messageId: row.id,
                correlationId: row.correlation_id,
                headers: {
                  "x-correlation-id": row.correlation_id,
                  eventId: row.id,
                  eventType: row.event_type,
                  eventVersion: row.event_version,
                },
              },
              (err) => (err ? reject(err) : resolve()),
            );
          });
          await client.query("UPDATE outbox_events SET published_at = NOW(), last_error = NULL WHERE id = $1", [row.id]);
        } catch (err) {
          const nextAttempts = row.attempts + 1;
          const backoffSeconds = Math.min(60, 2 ** Math.min(nextAttempts, 6));
          const message = err instanceof Error ? err.message : String(err);
          await client.query(
            `UPDATE outbox_events
             SET attempts = $2,
                 last_error = $3,
                 next_attempt_at = NOW() + ($4 || ' seconds')::interval
             WHERE id = $1`,
            [row.id, nextAttempts, message.slice(0, 500), backoffSeconds],
          );
          this.logger.warn({ err, eventId: row.id, nextAttempts, backoffSeconds }, "Failed to publish outbox event");
        }
      }
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }
}
