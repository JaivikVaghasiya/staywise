# ADR-001: Service Boundaries and Database-per-Service

- **Status:** Accepted
- **Date:** 2026-12-26

## Context

StayWise needs clear ownership across nine services while staying lightweight enough to run on a single developer machine.

## Decision

- Each service owns one cohesive domain and its own PostgreSQL database, credentials, and migrations.
- For local development, all 8 databases live inside one `postgres:16-alpine` container (`identity_db`, `catalog_db`, `search_db`, `availability_db`, `pricing_db`, `booking_db`, `payment_db`, `notification_db`).
- `PUBLIC` privileges are revoked on every database so each service role can access only its own database.
- Redis is reserved for ephemeral edge data (rate limits, short-lived cache) and never acts as the sole record of bookings, payments, or inventory.
- `apps/` and `services/` share contracts (`contracts/`) and infra config, never shared domain packages.

## Consequences

- Cross-service DB queries fail at the PostgreSQL permission boundary from day one.
- Lower local memory/CPU footprint than 8 Postgres containers.
- Splitting a service onto its own Postgres server later requires only changing its connection string.
