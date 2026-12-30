# Booking Service

Node.js + TypeScript + Express.js service owning bookings, immutable snapshots, Saga state, idempotency records, and booking lifecycle outbox events (`booking_db`).

- Public API (via Gateway, JWT required):
  - `POST /api/v1/bookings` (requires `Idempotency-Key` header)
  - `GET /api/v1/bookings/:bookingId` (owner or `ADMIN`, includes `sagaSteps`)
  - `GET /api/v1/users/me/bookings`
  - `POST /api/v1/bookings/:bookingId/cancel` (owner or `ADMIN`, policy-based refund + inventory release)
- Background workers:
  - `OutboxPublisher`: publishes `booking.created`, `booking.confirmed`, `booking.failed`, `booking.cancelled`.
  - `SagaRecoveryWorker`: recovers stale `PENDING` / `CANCELLATION_PENDING` Sagas (see [saga-recovery.md](../../docs/runbooks/saga-recovery.md)).
- Migrations: `npm run migrate` (`migrations/001_init.sql`)
