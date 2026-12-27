# ADR-008: Inventory Concurrency Control and Hold TTL

- **Status:** Accepted
- **Date:** 2026-12-26

## Context

Multi-night hotel bookings must never partially reserve a stay or oversell a room under concurrent requests.

## Decision

- Track inventory per `(hotel_id, room_type_id, stay_date)` with `reserved_quantity <= total_quantity` enforced by a PostgreSQL `CHECK` constraint.
- Expand stays as half-open intervals `[checkIn, checkOut)` sorted ascending by calendar date.
- Acquire row locks in deterministic date order using `SELECT ... FOR UPDATE` inside a single DB transaction (`HoldRooms`, `ReleaseReservation`, and expiry worker) to prevent deadlocks and partial reservations.
- Every mutating gRPC RPC accepts an `operation_id` recorded in `idempotency_operations` inside the same transaction so retries return the original result safely.
- Holds expire after a configurable TTL (default `600s` / 10 minutes). A background worker reclaims expired `HELD` rows using `FOR UPDATE SKIP LOCKED` and writes `availability.reservation.expired` to `outbox_events` in the same transaction.
- Manager inventory HTTP endpoints verify property ownership by calling Catalog's internal snapshot endpoint (`managerId`), never querying `catalog_db`.

## Consequences

- Zero overbooking and deadlock-free multi-night locking enforced by PostgreSQL.
- Trade-off: pessimistic row locks serialize contention on the exact same room/date, which is ideal for last-room correctness and acceptable at hotel-booking write rates.
