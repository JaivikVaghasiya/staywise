# RabbitMQ Queues, Retries & DLQ Runbook

## Retry Ladder

`notification-service` uses separate TTL retry queues so different delays never head-of-line block each other:

1. Failure #1 → `notification.booking-events.retry.5s`
2. Failure #2 → `notification.booking-events.retry.30s`
3. Failure #3 → `notification.booking-events.retry.120s`
4. Failure > 3 (or malformed JSON envelope) → `notification.booking-events.dlq` via `staywise.dlx`

## Inspect Queues

```bash
docker compose exec rabbitmq rabbitmqctl list_queues -p / name messages consumers
```

Or open the Management UI at `http://127.0.0.1:15672` (`staywise_mq` / `change_me_mq`).

## Peek a Dead-Lettered Message (without removing it)

```bash
curl -s -u staywise_mq:change_me_mq \
  -X POST http://127.0.0.1:15672/api/queues/%2F/notification.booking-events.dlq/get \
  -H "Content-Type: application/json" \
  -d '{"count":5,"ackmode":"ack_requeue_true","encoding":"auto"}'
```

Inspect `properties.headers.x-error` and `properties.headers.x-retry-count` to identify the root cause.

## Replay From DLQ Safely

Once the bug or schema issue is fixed, move messages back to `notification.booking-events` using the Management UI ("Move messages" plugin/tab) or by re-publishing with the original `eventId`. Because consumers deduplicate on `inbox_events(event_id)`, replaying already-processed messages is safe.
