import pg from "pg";

const SEED_PLANS = [
  {
    hotelId: "22222222-2222-4222-8222-222222222101",
    roomTypeId: "33333333-3333-4333-8333-333333333101",
    currency: "INR",
    baseNightlyMinor: 550000, // INR 5,500.00
    taxBps: 1200,
    serviceFeeMinor: 35000,
    discountBps: 0,
    cancellationFreeHours: 24,
  },
  {
    hotelId: "22222222-2222-4222-8222-222222222101",
    roomTypeId: "33333333-3333-4333-8333-333333333102",
    currency: "INR",
    baseNightlyMinor: 920000, // INR 9,200.00
    taxBps: 1800,
    serviceFeeMinor: 50000,
    discountBps: 500,
    cancellationFreeHours: 24,
  },
  {
    hotelId: "22222222-2222-4222-8222-222222222102",
    roomTypeId: "33333333-3333-4333-8333-333333333201",
    currency: "INR",
    baseNightlyMinor: 1100000, // INR 11,000.00
    taxBps: 1800,
    serviceFeeMinor: 60000,
    discountBps: 0,
    cancellationFreeHours: 48,
  },
  {
    hotelId: "22222222-2222-4222-8222-222222222103",
    roomTypeId: "33333333-3333-4333-8333-333333333301",
    currency: "INR",
    baseNightlyMinor: 420000, // INR 4,200.00
    taxBps: 1200,
    serviceFeeMinor: 25000,
    discountBps: 0,
    cancellationFreeHours: 24,
  },
];

const SEED_SEASONAL = [
  {
    id: "77777777-7777-4777-8777-777777777101",
    hotelId: "22222222-2222-4222-8222-222222222101",
    roomTypeId: "33333333-3333-4333-8333-333333333101",
    startDate: "2027-01-11",
    endDate: "2027-01-15",
    nightlyMinor: 650000, // INR 6,500.00 peak override
  },
];

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error("DATABASE_URL is required");

  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    for (const p of SEED_PLANS) {
      await client.query(
        `INSERT INTO rate_plans (
          hotel_id, room_type_id, currency, base_nightly_minor, tax_bps,
          service_fee_minor, discount_bps, cancellation_free_hours
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
        ON CONFLICT (hotel_id, room_type_id) DO NOTHING`,
        [p.hotelId, p.roomTypeId, p.currency, p.baseNightlyMinor, p.taxBps, p.serviceFeeMinor, p.discountBps, p.cancellationFreeHours],
      );
    }
    for (const s of SEED_SEASONAL) {
      await client.query(
        `INSERT INTO seasonal_rates (id, hotel_id, room_type_id, start_date, end_date, nightly_minor)
         VALUES ($1,$2,$3,$4::date,$5::date,$6)
         ON CONFLICT (id) DO NOTHING`,
        [s.id, s.hotelId, s.roomTypeId, s.startDate, s.endDate, s.nightlyMinor],
      );
    }
    console.log(`Seeded ${SEED_PLANS.length} rate plans and ${SEED_SEASONAL.length} seasonal rate (idempotent).`);
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error("Seed failed:", err);
  process.exit(1);
});
