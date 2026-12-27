import pg from "pg";
import { expandStayNights } from "../domain/dates.js";

const SEED_ROOMS = [
  { hotelId: "22222222-2222-4222-8222-222222222101", roomTypeId: "33333333-3333-4333-8333-333333333101", qty: 5 },
  { hotelId: "22222222-2222-4222-8222-222222222101", roomTypeId: "33333333-3333-4333-8333-333333333102", qty: 3 },
  { hotelId: "22222222-2222-4222-8222-222222222102", roomTypeId: "33333333-3333-4333-8333-333333333201", qty: 4 },
  { hotelId: "22222222-2222-4222-8222-222222222103", roomTypeId: "33333333-3333-4333-8333-333333333301", qty: 6 },
];

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error("DATABASE_URL is required");

  const nights = expandStayNights("2026-12-26", "2027-04-01");
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    await client.query("BEGIN");
    for (const room of SEED_ROOMS) {
      await client.query(
        `INSERT INTO nightly_inventory (hotel_id, room_type_id, stay_date, total_quantity, reserved_quantity)
         SELECT $1::uuid, $2::uuid, d::date, $3, 0
         FROM unnest($4::date[]) AS d
         ON CONFLICT (hotel_id, room_type_id, stay_date) DO NOTHING`,
        [room.hotelId, room.roomTypeId, room.qty, nights],
      );
    }
    await client.query("COMMIT");
    console.log(`Seeded inventory for ${SEED_ROOMS.length} room types across ${nights.length} nights (idempotent).`);
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error("Seed failed:", err);
  process.exit(1);
});
