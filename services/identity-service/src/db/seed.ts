import bcrypt from "bcryptjs";
import pg from "pg";

export const SEED_USERS = [
  {
    id: "11111111-1111-4111-8111-111111111101",
    email: "guest@staywise.local",
    fullName: "Asha Guest",
    role: "GUEST",
  },
  {
    id: "11111111-1111-4111-8111-111111111201",
    email: "manager1@staywise.local",
    fullName: "Rohan Manager",
    role: "HOTEL_MANAGER",
  },
  {
    id: "11111111-1111-4111-8111-111111111202",
    email: "manager2@staywise.local",
    fullName: "Meera Manager",
    role: "HOTEL_MANAGER",
  },
  {
    id: "11111111-1111-4111-8111-111111111301",
    email: "admin@staywise.local",
    fullName: "Platform Admin",
    role: "ADMIN",
  },
] as const;

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error("DATABASE_URL is required");
  }
  const seedPassword = process.env.SEED_USER_PASSWORD ?? "StayWise123!";
  const passwordHash = await bcrypt.hash(seedPassword, 10);

  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    for (const user of SEED_USERS) {
      await client.query(
        `INSERT INTO users (id, email, password_hash, full_name, role, status)
         VALUES ($1, $2, $3, $4, $5, 'ACTIVE')
         ON CONFLICT (email) DO NOTHING`,
        [user.id, user.email, passwordHash, user.fullName, user.role],
      );
    }
    console.log(`Seeded ${SEED_USERS.length} users (idempotent).`);
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error("Seed failed:", err);
  process.exit(1);
});
