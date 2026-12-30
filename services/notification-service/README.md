# Notification Service

Node.js + TypeScript async consumer of `booking.confirmed`, `booking.cancelled`, and `booking.failed` events (`notification_db`, health HTTP `:8087`).

- Transactional `inbox_events` deduplication + `notification_attempts` record (`UNIQUE(event_id)`).
- Tiered exponential retry queues (`5s`, `30s`, `120s`) and DLQ (`notification.booking-events.dlq`).
- Simulated email adapter logs structured JSON (no sensitive tokens/PII).
- Migrations: `npm run migrate` (`migrations/001_init.sql`)
- Runbook: [rabbitmq-dlq.md](../../docs/runbooks/rabbitmq-dlq.md)
