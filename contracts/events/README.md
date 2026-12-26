# Event Contracts

All RabbitMQ domain events are published to the durable topic exchange `staywise.events`.

## Standard Envelope

```json
{
  "eventId": "uuid",
  "eventType": "booking.confirmed",
  "eventVersion": 1,
  "occurredAt": "2026-12-26T12:00:00Z",
  "producer": "booking-service",
  "correlationId": "uuid",
  "data": {}
}
```

## Initial Routing Keys

- `catalog.hotel.published`
- `catalog.hotel.updated`
- `catalog.room_type.created`
- `catalog.room_type.updated`
- `booking.created`
- `booking.confirmed`
- `booking.cancelled`
- `booking.failed`
- `payment.authorized`
- `payment.captured`
- `payment.failed`
- `availability.reservation.expired`

JSON schemas and sample payloads will be added starting in Phase 2 (`catalog.*`), Phase 3 (`availability.*`), Phase 6 (`booking.*`, `payment.*`).

## Rules

- Do not include credentials, tokens, or unnecessary PII in event payloads.
- Consumers must deduplicate by `eventId` and remain safe to replay.
- Additive schema changes keep the same `eventVersion`; breaking changes bump `eventVersion`.
