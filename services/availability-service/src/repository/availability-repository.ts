import { randomUUID } from "node:crypto";
import type pg from "pg";
import { expandStayNights, formatPgDate } from "../domain/dates.js";

export type ReservationStatus = "HELD" | "CONFIRMED" | "RELEASED" | "EXPIRED";

export class AvailabilityError extends Error {
  constructor(
    public readonly code: "INVALID_ARGUMENT" | "NOT_FOUND" | "FAILED_PRECONDITION" | "ALREADY_EXISTS",
    message: string,
  ) {
    super(message);
    this.name = "AvailabilityError";
  }
}

export interface ReservationView {
  reservationId: string;
  bookingId: string;
  hotelId: string;
  roomTypeId: string;
  checkIn: string;
  checkOut: string;
  quantity: number;
  status: ReservationStatus;
  expiresAt: string;
  operationId: string;
}

export interface NightlyInventoryItem {
  stayDate: string;
  totalQuantity: number;
  reservedQuantity: number;
  availableQuantity: number;
}

function mapReservation(row: Record<string, unknown>): ReservationView {
  return {
    reservationId: row.id as string,
    bookingId: row.booking_id as string,
    hotelId: row.hotel_id as string,
    roomTypeId: row.room_type_id as string,
    checkIn: formatPgDate(row.check_in),
    checkOut: formatPgDate(row.check_out),
    quantity: row.quantity as number,
    status: row.status as ReservationStatus,
    expiresAt: (row.expires_at as Date).toISOString(),
    operationId: row.operation_id as string,
  };
}

export class AvailabilityRepository {
  constructor(private readonly pool: pg.Pool) {}

  async ping(): Promise<void> {
    await this.pool.query("SELECT 1");
  }

  async checkAvailability(
    items: Array<{ hotelId: string; roomTypeId: string }>,
    checkIn: string,
    checkOut: string,
    quantity: number,
  ): Promise<Array<{ hotelId: string; roomTypeId: string; available: boolean; minAvailableRooms: number }>> {
    const nights = expandStayNights(checkIn, checkOut);
    if (items.length === 0) return [];

    const hotelIds = items.map((i) => i.hotelId);
    const roomTypeIds = items.map((i) => i.roomTypeId);

    const res = await this.pool.query(
      `WITH req AS (
         SELECT hotel_id, room_type_id
         FROM unnest($1::uuid[], $2::uuid[]) AS t(hotel_id, room_type_id)
       )
       SELECT r.hotel_id, r.room_type_id,
              COUNT(ni.stay_date)::int AS found_nights,
              COALESCE(MIN(ni.total_quantity - ni.reserved_quantity), 0)::int AS min_avail
       FROM req r
       LEFT JOIN nightly_inventory ni
         ON ni.hotel_id = r.hotel_id
        AND ni.room_type_id = r.room_type_id
        AND ni.stay_date = ANY($3::date[])
       GROUP BY r.hotel_id, r.room_type_id`,
      [hotelIds, roomTypeIds, nights],
    );

    const lookup = new Map<string, { foundNights: number; minAvail: number }>();
    for (const row of res.rows) {
      lookup.set(`${row.hotel_id}:${row.room_type_id}`, {
        foundNights: row.found_nights as number,
        minAvail: row.min_avail as number,
      });
    }

    return items.map((item) => {
      const entry = lookup.get(`${item.hotelId}:${item.roomTypeId}`);
      const allNightsPresent = entry !== undefined && entry.foundNights === nights.length;
      const minAvail = allNightsPresent ? Math.max(0, entry.minAvail) : 0;
      return {
        hotelId: item.hotelId,
        roomTypeId: item.roomTypeId,
        available: allNightsPresent && minAvail >= quantity,
        minAvailableRooms: minAvail,
      };
    });
  }

  async holdRooms(params: {
    operationId: string;
    bookingId: string;
    hotelId: string;
    roomTypeId: string;
    checkIn: string;
    checkOut: string;
    quantity: number;
    ttlSeconds: number;
  }): Promise<ReservationView> {
    const nights = expandStayNights(params.checkIn, params.checkOut);
    if (params.quantity < 1) {
      throw new AvailabilityError("INVALID_ARGUMENT", "quantity must be >= 1.");
    }

    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");

      const existingOp = await client.query(
        "SELECT response_json FROM idempotency_operations WHERE operation_id = $1",
        [params.operationId],
      );
      if (existingOp.rowCount) {
        await client.query("COMMIT");
        return existingOp.rows[0].response_json as ReservationView;
      }

      // Lock rows in sorted stay_date order to prevent deadlocks across overlapping holds.
      const invRes = await client.query(
        `SELECT stay_date, total_quantity, reserved_quantity
         FROM nightly_inventory
         WHERE hotel_id = $1 AND room_type_id = $2 AND stay_date = ANY($3::date[])
         ORDER BY stay_date ASC
         FOR UPDATE`,
        [params.hotelId, params.roomTypeId, nights],
      );

      if (invRes.rowCount !== nights.length) {
        throw new AvailabilityError("FAILED_PRECONDITION", "Inventory not configured for all requested nights.");
      }

      for (const row of invRes.rows) {
        const available = (row.total_quantity as number) - (row.reserved_quantity as number);
        if (available < params.quantity) {
          throw new AvailabilityError(
            "FAILED_PRECONDITION",
            `Insufficient inventory on ${formatPgDate(row.stay_date)}.`,
          );
        }
      }

      await client.query(
        `UPDATE nightly_inventory
         SET reserved_quantity = reserved_quantity + $4, updated_at = NOW()
         WHERE hotel_id = $1 AND room_type_id = $2 AND stay_date = ANY($3::date[])`,
        [params.hotelId, params.roomTypeId, nights, params.quantity],
      );

      const reservationId = randomUUID();
      const resInsert = await client.query(
        `INSERT INTO reservations (
          id, operation_id, booking_id, hotel_id, room_type_id,
          check_in, check_out, quantity, status, expires_at
        ) VALUES ($1,$2,$3,$4,$5,$6::date,$7::date,$8,'HELD',NOW() + ($9 || ' seconds')::interval)
        RETURNING *`,
        [
          reservationId, params.operationId, params.bookingId, params.hotelId, params.roomTypeId,
          params.checkIn, params.checkOut, params.quantity, params.ttlSeconds,
        ],
      );

      await client.query(
        `INSERT INTO reservation_nights (reservation_id, hotel_id, room_type_id, stay_date, quantity)
         SELECT $1::uuid, $2::uuid, $3::uuid, d::date, $5
         FROM unnest($4::date[]) AS d`,
        [reservationId, params.hotelId, params.roomTypeId, nights, params.quantity],
      );

      const view = mapReservation(resInsert.rows[0]);
      await client.query(
        `INSERT INTO idempotency_operations (operation_id, operation_type, reservation_id, response_json)
         VALUES ($1, 'HOLD', $2, $3::jsonb)`,
        [params.operationId, reservationId, JSON.stringify(view)],
      );

      await client.query("COMMIT");
      return view;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async confirmHold(operationId: string, reservationId: string): Promise<ReservationView> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");

      const existingOp = await client.query(
        "SELECT response_json FROM idempotency_operations WHERE operation_id = $1",
        [operationId],
      );
      if (existingOp.rowCount) {
        await client.query("COMMIT");
        return existingOp.rows[0].response_json as ReservationView;
      }

      const resRow = await client.query("SELECT * FROM reservations WHERE id = $1 FOR UPDATE", [reservationId]);
      if (!resRow.rowCount) {
        throw new AvailabilityError("NOT_FOUND", "Reservation not found.");
      }

      const current = mapReservation(resRow.rows[0]);
      if (current.status === "CONFIRMED") {
        await client.query(
          `INSERT INTO idempotency_operations (operation_id, operation_type, reservation_id, response_json)
           VALUES ($1, 'CONFIRM', $2, $3::jsonb)`,
          [operationId, reservationId, JSON.stringify(current)],
        );
        await client.query("COMMIT");
        return current;
      }
      if (current.status !== "HELD") {
        throw new AvailabilityError("FAILED_PRECONDITION", `Cannot confirm reservation in status ${current.status}.`);
      }
      if (new Date(current.expiresAt).getTime() <= Date.now()) {
        await this.releaseNightsAndMark(client, current.reservationId, "EXPIRED", operationId);
        await client.query("COMMIT");
        throw new AvailabilityError("FAILED_PRECONDITION", "Reservation hold has expired.");
      }

      const updated = await client.query(
        "UPDATE reservations SET status = 'CONFIRMED', updated_at = NOW() WHERE id = $1 RETURNING *",
        [reservationId],
      );
      const view = mapReservation(updated.rows[0]);
      await client.query(
        `INSERT INTO idempotency_operations (operation_id, operation_type, reservation_id, response_json)
         VALUES ($1, 'CONFIRM', $2, $3::jsonb)`,
        [operationId, reservationId, JSON.stringify(view)],
      );

      await client.query("COMMIT");
      return view;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async releaseReservation(operationId: string, reservationId: string, correlationId: string): Promise<ReservationView> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");

      const existingOp = await client.query(
        "SELECT response_json FROM idempotency_operations WHERE operation_id = $1",
        [operationId],
      );
      if (existingOp.rowCount) {
        await client.query("COMMIT");
        return existingOp.rows[0].response_json as ReservationView;
      }

      const resRow = await client.query("SELECT * FROM reservations WHERE id = $1 FOR UPDATE", [reservationId]);
      if (!resRow.rowCount) {
        throw new AvailabilityError("NOT_FOUND", "Reservation not found.");
      }

      const current = mapReservation(resRow.rows[0]);
      let view = current;
      if (current.status === "HELD" || current.status === "CONFIRMED") {
        view = await this.releaseNightsAndMark(client, reservationId, "RELEASED", correlationId);
      }

      await client.query(
        `INSERT INTO idempotency_operations (operation_id, operation_type, reservation_id, response_json)
         VALUES ($1, 'RELEASE', $2, $3::jsonb)`,
        [operationId, reservationId, JSON.stringify(view)],
      );

      await client.query("COMMIT");
      return view;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async getReservationStatus(reservationId?: string, operationId?: string): Promise<ReservationView> {
    let res;
    if (reservationId) {
      res = await this.pool.query("SELECT * FROM reservations WHERE id = $1", [reservationId]);
    } else if (operationId) {
      res = await this.pool.query("SELECT * FROM reservations WHERE operation_id = $1", [operationId]);
    } else {
      throw new AvailabilityError("INVALID_ARGUMENT", "reservation_id or operation_id is required.");
    }
    if (!res.rowCount) {
      throw new AvailabilityError("NOT_FOUND", "Reservation not found.");
    }
    return mapReservation(res.rows[0]);
  }

  async expireDueHolds(batchSize = 25): Promise<number> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const due = await client.query(
        `SELECT id FROM reservations
         WHERE status = 'HELD' AND expires_at <= NOW()
         ORDER BY expires_at ASC
         LIMIT $1
         FOR UPDATE SKIP LOCKED`,
        [batchSize],
      );
      if (!due.rowCount) {
        await client.query("COMMIT");
        return 0;
      }
      for (const row of due.rows) {
        await this.releaseNightsAndMark(client, row.id as string, "EXPIRED", `expiry-${row.id as string}`);
      }
      await client.query("COMMIT");
      return due.rowCount;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async setInventory(params: {
    hotelId: string;
    roomTypeId: string;
    from: string;
    to: string;
    totalQuantity: number;
    actorId: string;
  }): Promise<NightlyInventoryItem[]> {
    const nights = expandStayNights(params.from, params.to);
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      for (const night of nights) {
        const res = await client.query(
          `INSERT INTO nightly_inventory (hotel_id, room_type_id, stay_date, total_quantity, reserved_quantity)
           VALUES ($1, $2, $3::date, $4, 0)
           ON CONFLICT (hotel_id, room_type_id, stay_date) DO UPDATE SET
             total_quantity = EXCLUDED.total_quantity,
             updated_at = NOW()
           WHERE EXCLUDED.total_quantity >= nightly_inventory.reserved_quantity`,
          [params.hotelId, params.roomTypeId, night, params.totalQuantity],
        );
        if (!res.rowCount) {
          throw new AvailabilityError(
            "FAILED_PRECONDITION",
            `Cannot reduce totalQuantity below reservedQuantity on ${night}.`,
          );
        }
        await client.query(
          `INSERT INTO inventory_audit_log (id, hotel_id, room_type_id, stay_date, total_quantity, actor_id)
           VALUES ($1, $2, $3, $4::date, $5, $6)`,
          [randomUUID(), params.hotelId, params.roomTypeId, night, params.totalQuantity, params.actorId],
        );
      }
      await client.query("COMMIT");
      return this.getInventory(params.hotelId, params.roomTypeId, params.from, params.to);
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async getInventory(hotelId: string, roomTypeId: string, from: string, to: string): Promise<NightlyInventoryItem[]> {
    expandStayNights(from, to);
    const res = await this.pool.query(
      `SELECT stay_date, total_quantity, reserved_quantity
       FROM nightly_inventory
       WHERE hotel_id = $1 AND room_type_id = $2
         AND stay_date >= $3::date AND stay_date < $4::date
       ORDER BY stay_date ASC`,
      [hotelId, roomTypeId, from, to],
    );
    return res.rows.map((r) => ({
      stayDate: formatPgDate(r.stay_date),
      totalQuantity: r.total_quantity as number,
      reservedQuantity: r.reserved_quantity as number,
      availableQuantity: (r.total_quantity as number) - (r.reserved_quantity as number),
    }));
  }

  private async releaseNightsAndMark(
    client: pg.PoolClient,
    reservationId: string,
    nextStatus: "RELEASED" | "EXPIRED",
    correlationId: string,
  ): Promise<ReservationView> {
    const nightsRes = await client.query(
      `SELECT hotel_id, room_type_id, stay_date, quantity
       FROM reservation_nights
       WHERE reservation_id = $1
       ORDER BY stay_date ASC`,
      [reservationId],
    );

    if (nightsRes.rowCount) {
      const hotelId = nightsRes.rows[0].hotel_id as string;
      const roomTypeId = nightsRes.rows[0].room_type_id as string;
      const qty = nightsRes.rows[0].quantity as number;
      const dates = nightsRes.rows.map((r) => formatPgDate(r.stay_date));

      await client.query(
        `SELECT stay_date FROM nightly_inventory
         WHERE hotel_id = $1 AND room_type_id = $2 AND stay_date = ANY($3::date[])
         ORDER BY stay_date ASC
         FOR UPDATE`,
        [hotelId, roomTypeId, dates],
      );

      await client.query(
        `UPDATE nightly_inventory
         SET reserved_quantity = GREATEST(0, reserved_quantity - $4), updated_at = NOW()
         WHERE hotel_id = $1 AND room_type_id = $2 AND stay_date = ANY($3::date[])`,
        [hotelId, roomTypeId, dates, qty],
      );
    }

    const updated = await client.query(
      "UPDATE reservations SET status = $2, updated_at = NOW() WHERE id = $1 RETURNING *",
      [reservationId, nextStatus],
    );
    const view = mapReservation(updated.rows[0]);

    if (nextStatus === "EXPIRED") {
      const eventId = randomUUID();
      const envelope = {
        eventId,
        eventType: "availability.reservation.expired",
        eventVersion: 1,
        occurredAt: new Date().toISOString(),
        producer: "availability-service",
        correlationId,
        data: {
          reservationId: view.reservationId,
          bookingId: view.bookingId,
          hotelId: view.hotelId,
          roomTypeId: view.roomTypeId,
          checkIn: view.checkIn,
          checkOut: view.checkOut,
          quantity: view.quantity,
          expiredAt: new Date().toISOString(),
        },
      };
      await client.query(
        `INSERT INTO outbox_events (id, event_type, event_version, routing_key, correlation_id, payload)
         VALUES ($1, 'availability.reservation.expired', 1, 'availability.reservation.expired', $2, $3::jsonb)`,
        [eventId, correlationId, JSON.stringify(envelope)],
      );
    }

    return view;
  }
}
