# Search Service

Node.js + TypeScript + Express.js service owning the denormalized hotel/room-type search read model (`search_db`).

- Consumes `catalog.#` events from RabbitMQ (`staywise.events`) with manual acks, `inbox_events` deduplication, bounded retries, and DLQ.
- Calls `Availability.CheckAvailability` and `Pricing.GetQuotesForSearch` via **batched parallel gRPC** with deadlines (`2000ms`), independent 3-state circuit breakers, and graceful degradation.
- Public API (via Gateway): `GET /api/v1/hotels/search`, `GET /api/v1/hotels/{hotelId}/availability`.
- Health: `GET /health/live`, `GET /health/ready` (reports circuit breaker states).
- Migrations: `npm run migrate` (`migrations/001_init.sql`)
