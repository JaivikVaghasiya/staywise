# Saga Recovery Runbook

## How Recovery Works

`SagaRecoveryWorker` in `booking-service` polls `saga_instances` every `RECOVERY_POLL_INTERVAL_MS` (default `10s`) for rows with `status = 'IN_PROGRESS'` whose `updated_at` is older than `RECOVERY_STALE_SECONDS` (default `30s`), claiming them with `FOR UPDATE SKIP LOCKED` and bumping `updated_at` as a soft lease.

- **Stale `CHECKOUT`:** queries `Payment.GetPaymentStatus` and `Availability.GetReservationStatus`.
  - Payment `CAPTURED` → confirms hold if still `HELD`, marks `CONFIRMED` + outbox `booking.confirmed`.
  - Payment `AUTHORIZED` → voids authorization + releases hold, marks `FAILED` (`COMPENSATED`) + outbox `booking.failed`.
  - No payment / `FAILED` / `VOIDED` → releases hold if present, marks `FAILED`.
- **Stale `CANCELLATION`:** queries `Payment.GetPaymentStatus`.
  - Refund already done or `0` → releases reservation, marks `CANCELLED` + outbox `booking.cancelled`.
  - Refund not yet issued and `cancelRefundAmountMinor` known → retries idempotent `RefundPayment`, then releases reservation, marks `CANCELLED`.
  - Refund never determined → reverts safely to `CONFIRMED`.

## Inspect Stuck Sagas

```bash
docker compose exec postgres psql -U booking_user -d booking_db -c \
  "SELECT s.booking_id, s.saga_type, s.current_step, s.status, s.updated_at, b.status AS booking_status
   FROM saga_instances s
   JOIN bookings b ON b.id = s.booking_id
   WHERE s.status = 'IN_PROGRESS'
   ORDER BY s.updated_at ASC;"
```

## Inspect Steps for One Booking

```bash
docker compose exec postgres psql -U booking_user -d booking_db -c \
  "SELECT step_name, status, details, created_at
   FROM saga_steps WHERE booking_id = '<booking-uuid>' ORDER BY created_at ASC;"
```

## Simulate Mid-Saga Crash Recovery

Insert or pause a `PENDING` / `IN_PROGRESS` checkout whose `updated_at` is older than 30s (e.g., set `updated_at = NOW() - interval '2 minutes'`) while keeping its remote payment/hold state, then watch `booking-service` logs for `Recovered mid-flight checkout` / `Recovered incomplete checkout`.
