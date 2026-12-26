import pg from "pg";

const SEED_HOTELS = [
  {
    id: "22222222-2222-4222-8222-222222222101",
    name: "Sea Breeze Resort",
    description: "Beachfront resort near Baga.",
    propertyType: "RESORT",
    city: "Goa",
    state: "Goa",
    country: "IN",
    addressLine: "14 Calangute Beach Rd",
    postalCode: "403516",
    starRating: 4,
    cancelHours: 24,
    amenities: ["wifi", "pool", "breakfast", "parking"],
    status: "PUBLISHED",
    managerId: "11111111-1111-4111-8111-111111111201",
  },
  {
    id: "22222222-2222-4222-8222-222222222102",
    name: "Pink City Heritage Hotel",
    description: "Courtyard stay near Hawa Mahal.",
    propertyType: "HOTEL",
    city: "Jaipur",
    state: "Rajasthan",
    country: "IN",
    addressLine: "8 Johari Bazaar",
    postalCode: "302003",
    starRating: 5,
    cancelHours: 48,
    amenities: ["wifi", "restaurant", "spa"],
    status: "PUBLISHED",
    managerId: "11111111-1111-4111-8111-111111111202",
  },
  {
    id: "22222222-2222-4222-8222-222222222103",
    name: "Indiranagar Urban Suites",
    description: "Modern suites for business travelers.",
    propertyType: "APARTMENT",
    city: "Bengaluru",
    state: "Karnataka",
    country: "IN",
    addressLine: "100 Feet Road",
    postalCode: "560038",
    starRating: 4,
    cancelHours: 24,
    amenities: ["wifi", "kitchen", "gym"],
    status: "DRAFT",
    managerId: "11111111-1111-4111-8111-111111111201",
  },
] as const;

const SEED_ROOMS = [
  {
    id: "33333333-3333-4333-8333-333333333101",
    hotelId: "22222222-2222-4222-8222-222222222101",
    name: "Deluxe Sea View",
    description: "Balcony facing the sea.",
    bedType: "King",
    maxAdults: 2,
    maxChildren: 1,
    amenities: ["ac", "balcony", "minibar"],
  },
  {
    id: "33333333-3333-4333-8333-333333333102",
    hotelId: "22222222-2222-4222-8222-222222222101",
    name: "Family Suite",
    description: "Two rooms with lounge.",
    bedType: "Queen + Twin",
    maxAdults: 4,
    maxChildren: 2,
    amenities: ["ac", "sofa", "kitchenette"],
  },
  {
    id: "33333333-3333-4333-8333-333333333201",
    hotelId: "22222222-2222-4222-8222-222222222102",
    name: "Royal Courtyard Room",
    description: "Traditional carved interiors.",
    bedType: "King",
    maxAdults: 2,
    maxChildren: 1,
    amenities: ["ac", "bathtub", "breakfast"],
  },
  {
    id: "33333333-3333-4333-8333-333333333301",
    hotelId: "22222222-2222-4222-8222-222222222103",
    name: "Studio Suite",
    description: "Compact studio with desk.",
    bedType: "Queen",
    maxAdults: 2,
    maxChildren: 0,
    amenities: ["ac", "desk", "washer"],
  },
] as const;

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error("DATABASE_URL is required");

  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    for (const h of SEED_HOTELS) {
      await client.query(
        `INSERT INTO hotels (
          id, name, description, property_type, city, state, country,
          address_line, postal_code, star_rating, amenities, image_urls,
          cancellation_free_hours, status, manager_id, published_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'{}',$12,$13,$14,
          CASE WHEN $13 = 'PUBLISHED' THEN NOW() ELSE NULL END)
        ON CONFLICT (id) DO NOTHING`,
        [
          h.id, h.name, h.description, h.propertyType, h.city, h.state, h.country,
          h.addressLine, h.postalCode, h.starRating, h.amenities, h.cancelHours, h.status, h.managerId,
        ],
      );
    }

    for (const rt of SEED_ROOMS) {
      await client.query(
        `INSERT INTO room_types (
          id, hotel_id, name, description, max_adults, max_children, bed_type, amenities, image_urls, status
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'{}','ACTIVE')
        ON CONFLICT (id) DO NOTHING`,
        [rt.id, rt.hotelId, rt.name, rt.description, rt.maxAdults, rt.maxChildren, rt.bedType, rt.amenities],
      );
    }

    // Queue deterministic outbox events for seeded published hotels and their rooms so Search syncs via RabbitMQ.
    const seedOutboxEvents: Array<{ id: string; type: string; data: Record<string, unknown> }> = [];
    for (const h of SEED_HOTELS) {
      if (h.status !== "PUBLISHED") continue;
      seedOutboxEvents.push({
        id: h.id.replace(/^22222222/, "99999999"),
        type: "catalog.hotel.published",
        data: {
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
          imageUrls: [],
          cancellationFreeHours: h.cancelHours,
          status: h.status,
          publishedAt: new Date().toISOString(),
        },
      });
    }
    for (const rt of SEED_ROOMS) {
      seedOutboxEvents.push({
        id: rt.id.replace(/^33333333/, "88888888"),
        type: "catalog.room_type.created",
        data: {
          roomTypeId: rt.id,
          hotelId: rt.hotelId,
          name: rt.name,
          description: rt.description,
          maxAdults: rt.maxAdults,
          maxChildren: rt.maxChildren,
          bedType: rt.bedType,
          amenities: rt.amenities,
          imageUrls: [],
          status: "ACTIVE",
        },
      });
    }
    for (const ev of seedOutboxEvents) {
      const envelope = {
        eventId: ev.id,
        eventType: ev.type,
        eventVersion: 1,
        occurredAt: new Date().toISOString(),
        producer: "hotel-catalog-service",
        correlationId: "seed-initial",
        data: ev.data,
      };
      await client.query(
        `INSERT INTO outbox_events (id, event_type, event_version, routing_key, correlation_id, payload)
         VALUES ($1, $2, 1, $2, 'seed-initial', $3::jsonb)
         ON CONFLICT (id) DO NOTHING`,
        [ev.id, ev.type, JSON.stringify(envelope)],
      );
    }
    console.log(`Seeded ${SEED_HOTELS.length} hotels, ${SEED_ROOMS.length} room types, and ${seedOutboxEvents.length} outbox events (idempotent).`);
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error("Seed failed:", err);
  process.exit(1);
});
