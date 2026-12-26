# Search Service

Node.js + TypeScript + Express.js service owning the denormalized hotel/room-type search read model (`search_db`).

- Consumes `catalog.#` events from RabbitMQ (`staywise.events`) with manual acks, `inbox_events` deduplication, bounded retries (`search.catalog-events.retry`), and DLQ (`search.catalog-events.dlq`).
- Public API (via Gateway): `GET /api/v1/hotels/search`
- Health: `GET /health/live`, `GET /health/ready`
- Migrations: `npm run migrate` (`migrations/001_init.sql`)
