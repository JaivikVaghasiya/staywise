# Pricing Service

Node.js + TypeScript service owning rate plans, seasonal nightly overrides, integer-minor-unit quote calculations, quote snapshots, and cancellation refund math (`pricing_db`).

- gRPC (`:50052`, requires `x-internal-token` metadata): `GetQuote`, `GetQuotesForSearch`, `GetCancellationAmount` — contract at [pricing.proto](../../contracts/proto/pricing/v1/pricing.proto).
- Internal HTTP (`:8084`, requires `x-internal-token`, not exposed via Gateway): `POST /api/v1/quotes`, `GET /api/v1/quotes/:quoteId`.
- Migrations: `npm run migrate` (`migrations/001_init.sql`)
- Seed: `npm run seed` (INR rate plans for all 4 seeded room types + 1 peak seasonal override `2027-01-11` → `2027-01-15`)
