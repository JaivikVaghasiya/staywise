import type pg from "pg";

export interface HotelEventData {
  hotelId: string;
  name: string;
  description?: string;
  propertyType: string;
  city: string;
  state?: string;
  country: string;
  addressLine: string;
  postalCode?: string;
  starRating: number;
  amenities: string[];
  imageUrls: string[];
  cancellationFreeHours: number;
  status: string;
  publishedAt?: string | null;
}

export interface RoomTypeEventData {
  roomTypeId: string;
  hotelId: string;
  name: string;
  description?: string;
  maxAdults: number;
  maxChildren: number;
  bedType?: string;
  amenities: string[];
  imageUrls: string[];
  status: string;
}

export interface SearchQuery {
  destination: string;
  adults: number;
  rooms: number;
  propertyType?: string;
  minRating?: number;
  amenities?: string[];
}

export interface RoomTypeSearchResult {
  roomTypeId: string;
  name: string;
  maxAdults: number;
  maxChildren: number;
  bedType: string;
  amenities: string[];
  imageUrls: string[];
}

export interface HotelSearchResult {
  hotelId: string;
  name: string;
  description: string;
  propertyType: string;
  city: string;
  state: string;
  country: string;
  addressLine: string;
  starRating: number;
  amenities: string[];
  imageUrls: string[];
  cancellationFreeHours: number;
  roomTypes: RoomTypeSearchResult[];
}

export class SearchRepository {
  constructor(private readonly pool: pg.Pool) {}

  async ping(): Promise<void> {
    await this.pool.query("SELECT 1");
  }

  async applyHotelEvent(eventId: string, eventType: string, data: HotelEventData): Promise<boolean> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const inbox = await client.query(
        "INSERT INTO inbox_events (event_id, event_type) VALUES ($1, $2) ON CONFLICT (event_id) DO NOTHING RETURNING event_id",
        [eventId, eventType],
      );
      if (!inbox.rowCount) {
        await client.query("COMMIT");
        return false;
      }

      await client.query(
        `INSERT INTO hotel_read_models (
          hotel_id, name, description, property_type, city, state, country,
          address_line, postal_code, star_rating, amenities, image_urls,
          cancellation_free_hours, status, published_at, updated_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,NOW())
        ON CONFLICT (hotel_id) DO UPDATE SET
          name = EXCLUDED.name,
          description = EXCLUDED.description,
          property_type = EXCLUDED.property_type,
          city = EXCLUDED.city,
          state = EXCLUDED.state,
          country = EXCLUDED.country,
          address_line = EXCLUDED.address_line,
          postal_code = EXCLUDED.postal_code,
          star_rating = EXCLUDED.star_rating,
          amenities = EXCLUDED.amenities,
          image_urls = EXCLUDED.image_urls,
          cancellation_free_hours = EXCLUDED.cancellation_free_hours,
          status = EXCLUDED.status,
          published_at = COALESCE(EXCLUDED.published_at, hotel_read_models.published_at),
          updated_at = NOW()`,
        [
          data.hotelId, data.name, data.description ?? "", data.propertyType,
          data.city, data.state ?? "", data.country, data.addressLine, data.postalCode ?? "",
          data.starRating, data.amenities, data.imageUrls, data.cancellationFreeHours,
          data.status, data.publishedAt ?? null,
        ],
      );
      await client.query("COMMIT");
      return true;
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  async applyRoomTypeEvent(eventId: string, eventType: string, data: RoomTypeEventData): Promise<boolean> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const inbox = await client.query(
        "INSERT INTO inbox_events (event_id, event_type) VALUES ($1, $2) ON CONFLICT (event_id) DO NOTHING RETURNING event_id",
        [eventId, eventType],
      );
      if (!inbox.rowCount) {
        await client.query("COMMIT");
        return false;
      }

      await client.query(
        `INSERT INTO room_type_read_models (
          room_type_id, hotel_id, name, description, max_adults, max_children,
          bed_type, amenities, image_urls, status, updated_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,NOW())
        ON CONFLICT (room_type_id) DO UPDATE SET
          hotel_id = EXCLUDED.hotel_id,
          name = EXCLUDED.name,
          description = EXCLUDED.description,
          max_adults = EXCLUDED.max_adults,
          max_children = EXCLUDED.max_children,
          bed_type = EXCLUDED.bed_type,
          amenities = EXCLUDED.amenities,
          image_urls = EXCLUDED.image_urls,
          status = EXCLUDED.status,
          updated_at = NOW()`,
        [
          data.roomTypeId, data.hotelId, data.name, data.description ?? "",
          data.maxAdults, data.maxChildren, data.bedType ?? "",
          data.amenities, data.imageUrls, data.status,
        ],
      );
      await client.query("COMMIT");
      return true;
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  async searchHotels(query: SearchQuery) {
    const params: unknown[] = [query.destination.toLowerCase()];
    const clauses: string[] = [
      "h.status = 'PUBLISHED'",
      "(lower(h.city) LIKE '%' || $1 || '%' OR lower(h.state) LIKE '%' || $1 || '%' OR lower(h.name) LIKE '%' || $1 || '%')",
    ];

    if (query.propertyType) {
      params.push(query.propertyType);
      clauses.push(`h.property_type = $${params.length}`);
    }
    if (query.minRating !== undefined) {
      params.push(query.minRating);
      clauses.push(`h.star_rating >= $${params.length}`);
    }
    if (query.amenities && query.amenities.length > 0) {
      params.push(query.amenities);
      clauses.push(`h.amenities @> $${params.length}::text[]`);
    }

    const minAdultsPerRoom = Math.ceil(query.adults / query.rooms);
    params.push(minAdultsPerRoom);
    const adultParamIdx = params.length;

    const sql = `
      SELECT h.hotel_id, h.name, h.description, h.property_type, h.city, h.state, h.country,
             h.address_line, h.star_rating, h.amenities, h.image_urls, h.cancellation_free_hours,
             rt.room_type_id, rt.name AS room_name, rt.max_adults, rt.max_children,
             rt.bed_type, rt.amenities AS room_amenities, rt.image_urls AS room_image_urls
      FROM hotel_read_models h
      JOIN room_type_read_models rt ON rt.hotel_id = h.hotel_id AND rt.status = 'ACTIVE'
      WHERE ${clauses.join(" AND ")} AND rt.max_adults >= $${adultParamIdx}
      ORDER BY h.star_rating DESC, h.name ASC, rt.name ASC
    `;

    const res = await this.pool.query(sql, params);
    return groupHotelRows(res.rows);
  }

  async getHotelById(hotelId: string, adults: number, rooms: number): Promise<HotelSearchResult | null> {
    const minAdultsPerRoom = Math.ceil(adults / rooms);
    const res = await this.pool.query(
      `SELECT h.hotel_id, h.name, h.description, h.property_type, h.city, h.state, h.country,
              h.address_line, h.star_rating, h.amenities, h.image_urls, h.cancellation_free_hours,
              rt.room_type_id, rt.name AS room_name, rt.max_adults, rt.max_children,
              rt.bed_type, rt.amenities AS room_amenities, rt.image_urls AS room_image_urls
       FROM hotel_read_models h
       JOIN room_type_read_models rt ON rt.hotel_id = h.hotel_id AND rt.status = 'ACTIVE'
       WHERE h.hotel_id = $1 AND h.status = 'PUBLISHED' AND rt.max_adults >= $2
       ORDER BY rt.name ASC`,
      [hotelId, minAdultsPerRoom],
    );
    const list = groupHotelRows(res.rows);
    return list[0] ?? null;
  }
}

function groupHotelRows(rows: Array<Record<string, unknown>>): HotelSearchResult[] {
  const hotels = new Map<string, HotelSearchResult>();
  for (const r of rows) {
    let entry = hotels.get(r.hotel_id as string);
    if (!entry) {
      entry = {
        hotelId: r.hotel_id as string,
        name: r.name as string,
        description: r.description as string,
        propertyType: r.property_type as string,
        city: r.city as string,
        state: r.state as string,
        country: r.country as string,
        addressLine: r.address_line as string,
        starRating: r.star_rating as number,
        amenities: (r.amenities as string[]) ?? [],
        imageUrls: (r.image_urls as string[]) ?? [],
        cancellationFreeHours: r.cancellation_free_hours as number,
        roomTypes: [],
      };
      hotels.set(entry.hotelId, entry);
    }
    entry.roomTypes.push({
      roomTypeId: r.room_type_id as string,
      name: r.room_name as string,
      maxAdults: r.max_adults as number,
      maxChildren: r.max_children as number,
      bedType: r.bed_type as string,
      amenities: (r.room_amenities as string[]) ?? [],
      imageUrls: (r.room_image_urls as string[]) ?? [],
    });
  }
  return Array.from(hotels.values());
}
