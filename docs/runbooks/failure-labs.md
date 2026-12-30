# Failure Labs Runbook

Six reproducible failure drills demonstrating StayWise's distributed-systems guarantees. Run automated drills via `./scripts/failure-labs.sh <lab>` (or inspect manually).

## Lab 1 — RabbitMQ Outage During Checkout (`rabbitmq-outage`)

1. Stop RabbitMQ: `docker compose stop rabbitmq`
2. Create a booking (`tok_ok`) via Gateway → returns `201 CONFIRMED` immediately (checkout never blocks on notifications).
3. Check `booking_db.outbox_events` → `published_at IS NULL` (pending safely).
4. Start RabbitMQ: `docker compose start rabbitmq`.
5. Within seconds `OutboxPublisher` confirms delivery and `notification-service` records the notification.

## Lab 2 — Payment Capture Timeout Reconciliation (`capture-timeout`)

1. Create a booking with `paymentToken: "tok_capture_timeout"`.
2. `payment-service` commits `CAPTURED` and sleeps `4500ms` (past Booking's `3000ms` gRPC deadline).
3. Booking logs `CAPTURE_PAYMENT:AMBIGUOUS`, calls `Payment.GetPaymentStatus`, sees `CAPTURED`, logs `RECONCILE_PAYMENT:SUCCEEDED`, and returns `201 CONFIRMED`.

## Lab 3 — Last-Room Contention (`last-room`)

1. Set a test date's `total_quantity = 1` via manager API or `availability_db`.
2. Fire 5 concurrent `POST /api/v1/bookings` requests with unique `Idempotency-Key`s.
3. Exactly `1` booking returns `201 CONFIRMED`; the other `4` return `422 FAILED (INSUFFICIENT_INVENTORY)`. Zero overbooking.

## Lab 4 — Duplicate Booking & Duplicate Event (`duplicates`)

- Re-send `POST /api/v1/bookings` with the same `Idempotency-Key` → `200 replayed: true`, same booking ID.
- Publish the same `eventId` twice to `staywise.events` → `notification_attempts` contains exactly `1` row.

## Lab 5 — Booking Service Crash Mid-Saga (`saga-recovery`)

See [saga-recovery.md](./saga-recovery.md). Seed a stale `PENDING` / `IN_PROGRESS` checkout holding a real room and watch `SagaRecoveryWorker` release the hold and mark the booking `FAILED`.

## Lab 6 — Search Dependency Outage & Circuit Breaker (`circuit-breaker`)

1. Stop `pricing-service`: `docker compose stop pricing-service`.
2. Hit `GET /api/v1/hotels/search?destination=Goa&checkIn=2027-01-10&checkOut=2027-01-13&adults=2&rooms=1` four times.
3. Responses return `availabilityStatus: "ok"`, `pricingStatus: "degraded"`.
4. `search-service` `/health/ready` and Prometheus metric `staywise_search_breaker_state{dependency="pricing-service"}` report `OPEN` (`1`).
5. Restart `pricing-service` to recover.
