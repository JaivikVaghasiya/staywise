# Communication Matrix

Internal service-to-service calls use Docker DNS (`staywise-net`) and must never loop back through the API Gateway.

| Caller | Callee | Protocol | Purpose |
|---|---|---|---|
| Client | API Gateway | REST (`/api/v1`) | Public API boundary |
| API Gateway | Identity, Catalog, Search, Booking | REST | Route public requests |
| API Gateway | Availability | REST (manager only) | Manage room inventory |
| Booking | Hotel Catalog | REST (internal) | Validate bookability & snapshot details/policy |
| Search | Availability | gRPC (batched) | Check availability across candidate room types |
| Search | Pricing | gRPC (batched) | Indicative pricing for search results |
| Booking | Pricing | gRPC | Authoritative quote & cancellation refund amount |
| Booking | Availability | gRPC | Hold, confirm, release, inspect reservations |
| Booking | Payment | gRPC | Authorize, capture, void, refund, inspect status |
| Catalog | RabbitMQ (`staywise.events`) | AMQP (Outbox) | Publish hotel & room-type changes |
| Booking | RabbitMQ (`staywise.events`) | AMQP (Outbox) | Publish booking lifecycle events |
| Availability | RabbitMQ (`staywise.events`) | AMQP (Outbox) | Publish `availability.reservation.expired` |
| Payment | RabbitMQ (`staywise.events`) | AMQP (Outbox) | Publish `payment.*` events |
| Search | RabbitMQ | AMQP consumer | Maintain search projection |
| Notification | RabbitMQ | AMQP consumer | Send simulated notifications asynchronously |

## Cross-Cutting Rules

- **REST errors:** `{ "code": "...", "message": "...", "details": ..., "requestId": "..." }` with proper HTTP status codes.
- **gRPC:** Explicit deadlines on every call; request ID & internal auth in metadata; operation/idempotency key on all mutations; standard gRPC status codes.
- **RabbitMQ:** Publisher confirms, persistent messages, manual acks, bounded delayed retries with exponential backoff, DLQ, and `eventId` Inbox deduplication.
- **Correlation:** Propagate `x-request-id` / `x-correlation-id` across HTTP headers, gRPC metadata, and RabbitMQ headers.
