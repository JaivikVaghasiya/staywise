import { randomUUID } from "node:crypto";
import type pg from "pg";

export interface BookingNotificationData {
  bookingId: string;
  userId: string;
  hotelName?: string;
  roomTypeName?: string;
  checkIn: string;
  checkOut: string;
  rooms: number;
  totalMinor?: number;
  currency?: string;
  refundableMinor?: number;
  failureReason?: string | null;
}

export class NotificationRepository {
  constructor(private readonly pool: pg.Pool) {}

  async ping(): Promise<void> {
    await this.pool.query("SELECT 1");
  }

  async recordAndSend(params: {
    eventId: string;
    eventType: string;
    correlationId: string;
    data: BookingNotificationData;
    subject: string;
    bodyPreview: string;
  }): Promise<boolean> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const inbox = await client.query(
        "INSERT INTO inbox_events (event_id, event_type) VALUES ($1, $2) ON CONFLICT (event_id) DO NOTHING RETURNING event_id",
        [params.eventId, params.eventType],
      );
      if (!inbox.rowCount) {
        await client.query("COMMIT");
        return false;
      }

      await client.query(
        `INSERT INTO notification_attempts (
          id, event_id, event_type, booking_id, recipient_user_id,
          channel, subject, body_preview, status, correlation_id
        ) VALUES ($1,$2,$3,$4,$5,'EMAIL',$6,$7,'SENT',$8)`,
        [
          randomUUID(),
          params.eventId,
          params.eventType,
          params.data.bookingId,
          params.data.userId,
          params.subject,
          params.bodyPreview,
          params.correlationId,
        ],
      );
      await client.query("COMMIT");
      return true;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }
}
