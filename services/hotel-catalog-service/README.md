# Hotel Catalog Service

Node.js + TypeScript + Express.js service owning hotels, room types, amenities, image URLs, cancellation policy, manager ownership, and publication state (`catalog_db`).

- Public/manager API: `POST/GET/PATCH /api/v1/hotels`, `POST /api/v1/hotels/{hotelId}/publish`, `POST/PATCH /api/v1/hotels/{hotelId}/room-types`
- Internal API (`x-internal-token`): `GET /internal/v1/hotels/{hotelId}/room-types/{roomTypeId}/snapshot`
- Health: `GET /health/live`, `GET /health/ready`
- OpenAPI: [openapi.yaml](./openapi.yaml)
- Migrations: `npm run migrate` (`migrations/001_init.sql`)
- Seed: `npm run seed` (Goa, Jaipur published; Bengaluru draft)
