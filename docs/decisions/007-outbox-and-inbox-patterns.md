# ADR-007: Transactional Outbox and Inbox Deduplication

- **Status:** Accepted
- **Date:** 2026-12-26

## Context

Updating PostgreSQL and publishing to RabbitMQ in separate network calls risks dual-write inconsistency (DB commits while RabbitMQ publish fails, or vice versa). RabbitMQ also guarantees at-least-once delivery, not exactly-once.

## Decision

- Producers (`hotel-catalog-service` in Phase 2, later `booking-service`, `availability-service`, `payment-service`) write domain changes and an `outbox_events` row in the **same local DB transaction**.
- A background publisher polls pending rows with `FOR UPDATE SKIP LOCKED`, publishes persistent JSON messages using RabbitMQ **publisher confirms**, and sets `published_at` only after broker confirmation. Failures back off exponentially.
- Consumers (`search-service` in Phase 2, `notification-service` in Phase 7) record `event_id` in `inbox_events` inside the same DB transaction as their projection/side-effect write, using manual RabbitMQ acknowledgements.
- Repeated `event_id` deliveries are ignored safely and acknowledged.
- Search stores `room_type_read_models` without a foreign key to `hotel_read_models` so out-of-order `catalog.room_type.*` events never fail or drop; queries join against `hotel_read_models WHERE status = 'PUBLISHED'`.

## Consequences

- Guarantees at-least-once publication even across RabbitMQ outages.
- Duplicate publishes (e.g., crash after confirm before updating `published_at`) are harmless because consumers deduplicate on `event_id`.
- Search results are eventually consistent with Catalog.
