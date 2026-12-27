import { randomUUID } from "node:crypto";
import type pg from "pg";
import {
  AppError,
  type BookingSnapshot,
  type Hotel,
  type HotelStatus,
  type PropertyType,
  type RoomType,
  type RoomTypeStatus,
} from "../domain/catalog.js";

function mapRoomRow(row: Record<string, unknown>): RoomType {
  return {
    id: row.id as string,
    hotelId: row.hotel_id as string,
    name: row.name as string,
    description: row.description as string,
    maxAdults: row.max_adults as number,
    maxChildren: row.max_children as number,
    bedType: row.bed_type as string,
    amenities: (row.amenities as string[]) ?? [],
    imageUrls: (row.image_urls as string[]) ?? [],
    status: row.status as RoomTypeStatus,
    createdAt: (row.created_at as Date).toISOString(),
    updatedAt: (row.updated_at as Date).toISOString(),
  };
}

function mapHotelRow(row: Record<string, unknown>, roomTypes: RoomType[]): Hotel {
  return {
    id: row.id as string,
    name: row.name as string,
    description: row.description as string,
    propertyType: row.property_type as PropertyType,
    city: row.city as string,
    state: row.state as string,
    country: row.country as string,
    addressLine: row.address_line as string,
    postalCode: row.postal_code as string,
    starRating: row.star_rating as number,
    amenities: (row.amenities as string[]) ?? [],
    imageUrls: (row.image_urls as string[]) ?? [],
    cancellationFreeHours: row.cancellation_free_hours as number,
    status: row.status as HotelStatus,
    managerId: row.manager_id as string,
    roomTypes,
    createdAt: (row.created_at as Date).toISOString(),
    updatedAt: (row.updated_at as Date).toISOString(),
    publishedAt: row.published_at ? (row.published_at as Date).toISOString() : null,
  };
}

function buildHotelEventData(h: Hotel) {
  return {
    hotelId: h.id,
    name: h.name,
    description: h.description,
    propertyType: h.propertyType,
    city: h.city,
    state: h.state,
    country: h.country,
    addressLine: h.addressLine,
    postalCode: h.postalCode,
    starRating: h.starRating,
    amenities: h.amenities,
    imageUrls: h.imageUrls,
    cancellationFreeHours: h.cancellationFreeHours,
    status: h.status,
    publishedAt: h.publishedAt,
  };
}

function buildRoomEventData(rt: RoomType) {
  return {
    roomTypeId: rt.id,
    hotelId: rt.hotelId,
    name: rt.name,
    description: rt.description,
    maxAdults: rt.maxAdults,
    maxChildren: rt.maxChildren,
    bedType: rt.bedType,
    amenities: rt.amenities,
    imageUrls: rt.imageUrls,
    status: rt.status,
  };
}

async function insertOutbox(
  client: pg.PoolClient,
  eventType: string,
  correlationId: string,
  data: Record<string, unknown>,
): Promise<void> {
  const eventId = randomUUID();
  const envelope = {
    eventId,
    eventType,
    eventVersion: 1,
    occurredAt: new Date().toISOString(),
    producer: "hotel-catalog-service",
    correlationId,
    data,
  };
  await client.query(
    `INSERT INTO outbox_events (id, event_type, event_version, routing_key, correlation_id, payload)
     VALUES ($1, $2, 1, $2, $3, $4::jsonb)`,
    [eventId, eventType, correlationId, JSON.stringify(envelope)],
  );
}

export class CatalogRepository {
  constructor(private readonly pool: pg.Pool) {}

  async ping(): Promise<void> {
    await this.pool.query("SELECT 1");
  }

  async createHotel(h: Omit<Hotel, "roomTypes" | "status" | "createdAt" | "updatedAt" | "publishedAt">): Promise<Hotel> {
    const res = await this.pool.query(
      `INSERT INTO hotels (
        id, name, description, property_type, city, state, country,
        address_line, postal_code, star_rating, amenities, image_urls,
        cancellation_free_hours, status, manager_id
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'DRAFT',$14)
      RETURNING *`,
      [
        h.id, h.name, h.description, h.propertyType, h.city, h.state, h.country,
        h.addressLine, h.postalCode, h.starRating, h.amenities, h.imageUrls,
        h.cancellationFreeHours, h.managerId,
      ],
    );
    return mapHotelRow(res.rows[0], []);
  }

  async getHotel(id: string): Promise<Hotel> {
    const res = await this.pool.query("SELECT * FROM hotels WHERE id = $1", [id]);
    if (!res.rowCount) {
      throw new AppError(404, "HOTEL_NOT_FOUND", "Hotel not found.");
    }
    const rooms = await this.listRoomTypes(id);
    return mapHotelRow(res.rows[0], rooms);
  }

  async updateHotel(h: Hotel, correlationId: string): Promise<Hotel> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const res = await client.query(
        `UPDATE hotels SET
          name = $2, description = $3, property_type = $4, city = $5, state = $6,
          country = $7, address_line = $8, postal_code = $9, star_rating = $10,
          amenities = $11, image_urls = $12, cancellation_free_hours = $13, updated_at = NOW()
        WHERE id = $1
        RETURNING *`,
        [
          h.id, h.name, h.description, h.propertyType, h.city, h.state,
          h.country, h.addressLine, h.postalCode, h.starRating,
          h.amenities, h.imageUrls, h.cancellationFreeHours,
        ],
      );
      const rooms = await this.listRoomTypes(h.id, client);
      const updated = mapHotelRow(res.rows[0], rooms);
      await insertOutbox(client, "catalog.hotel.updated", correlationId, buildHotelEventData(updated));
      await client.query("COMMIT");
      return updated;
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  async publishHotel(id: string, correlationId: string): Promise<Hotel> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const res = await client.query(
        `UPDATE hotels SET
          status = 'PUBLISHED',
          published_at = COALESCE(published_at, NOW()),
          updated_at = NOW()
        WHERE id = $1
        RETURNING *`,
        [id],
      );
      const rooms = await this.listRoomTypes(id, client);
      const updated = mapHotelRow(res.rows[0], rooms);
      await insertOutbox(client, "catalog.hotel.published", correlationId, buildHotelEventData(updated));
      for (const rt of rooms) {
        await insertOutbox(client, "catalog.room_type.updated", correlationId, buildRoomEventData(rt));
      }
      await client.query("COMMIT");
      return updated;
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  async countActiveRoomTypes(hotelId: string): Promise<number> {
    const res = await this.pool.query(
      "SELECT COUNT(*)::int AS count FROM room_types WHERE hotel_id = $1 AND status = 'ACTIVE'",
      [hotelId],
    );
    return res.rows[0].count as number;
  }

  async createRoomType(rt: Omit<RoomType, "createdAt" | "updatedAt">, correlationId: string): Promise<RoomType> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const res = await client.query(
        `INSERT INTO room_types (
          id, hotel_id, name, description, max_adults, max_children, bed_type, amenities, image_urls, status
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
        RETURNING *`,
        [
          rt.id, rt.hotelId, rt.name, rt.description, rt.maxAdults, rt.maxChildren,
          rt.bedType, rt.amenities, rt.imageUrls, rt.status,
        ],
      );
      const created = mapRoomRow(res.rows[0]);
      await insertOutbox(client, "catalog.room_type.created", correlationId, buildRoomEventData(created));
      await client.query("COMMIT");
      return created;
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  async getRoomType(hotelId: string, roomTypeId: string): Promise<RoomType> {
    const res = await this.pool.query(
      "SELECT * FROM room_types WHERE id = $1 AND hotel_id = $2",
      [roomTypeId, hotelId],
    );
    if (!res.rowCount) {
      throw new AppError(404, "ROOM_TYPE_NOT_FOUND", "Room type not found.");
    }
    return mapRoomRow(res.rows[0]);
  }

  async updateRoomType(rt: RoomType, correlationId: string): Promise<RoomType> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const res = await client.query(
        `UPDATE room_types SET
          name = $3, description = $4, max_adults = $5, max_children = $6,
          bed_type = $7, amenities = $8, image_urls = $9, status = $10, updated_at = NOW()
        WHERE id = $1 AND hotel_id = $2
        RETURNING *`,
        [
          rt.id, rt.hotelId, rt.name, rt.description, rt.maxAdults, rt.maxChildren,
          rt.bedType, rt.amenities, rt.imageUrls, rt.status,
        ],
      );
      const updated = mapRoomRow(res.rows[0]);
      await insertOutbox(client, "catalog.room_type.updated", correlationId, buildRoomEventData(updated));
      await client.query("COMMIT");
      return updated;
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  async getBookingSnapshot(hotelId: string, roomTypeId: string): Promise<BookingSnapshot> {
    const res = await this.pool.query(
      `SELECT h.id AS hotel_id, h.name AS hotel_name, h.city, h.country, h.address_line, h.status AS hotel_status,
              h.manager_id, rt.id AS room_type_id, rt.name AS room_type_name, rt.max_adults, rt.max_children,
              rt.status AS room_type_status, h.cancellation_free_hours
       FROM hotels h
       JOIN room_types rt ON rt.hotel_id = h.id
       WHERE h.id = $1 AND rt.id = $2`,
      [hotelId, roomTypeId],
    );
    if (!res.rowCount) {
      throw new AppError(404, "ROOM_TYPE_NOT_FOUND", "Hotel or room type not found.");
    }
    const r = res.rows[0];
    const hotelStatus = r.hotel_status as HotelStatus;
    const roomTypeStatus = r.room_type_status as RoomTypeStatus;
    return {
      hotelId: r.hotel_id as string,
      hotelName: r.hotel_name as string,
      city: r.city as string,
      country: r.country as string,
      addressLine: r.address_line as string,
      hotelStatus,
      roomTypeId: r.room_type_id as string,
      roomTypeName: r.room_type_name as string,
      maxAdults: r.max_adults as number,
      maxChildren: r.max_children as number,
      roomTypeStatus,
      cancellationFreeHours: r.cancellation_free_hours as number,
      managerId: r.manager_id as string,
      bookable: hotelStatus === "PUBLISHED" && roomTypeStatus === "ACTIVE",
    };
  }

  private async listRoomTypes(hotelId: string, client?: pg.PoolClient): Promise<RoomType[]> {
    const runner = client ?? this.pool;
    const res = await runner.query(
      "SELECT * FROM room_types WHERE hotel_id = $1 ORDER BY created_at ASC",
      [hotelId],
    );
    return res.rows.map(mapRoomRow);
  }
}
