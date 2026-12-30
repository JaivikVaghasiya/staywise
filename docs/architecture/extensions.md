# Future Extensions Design

StayWise's first release covers **hotel stays** only. Adding flights, airport transfers, activities, or packages later must preserve strict bounded-context ownership rather than turning `booking-service` into a distributed monolith.

## Adding New Travel Verticals

Each vertical is introduced as its own independently deployable service with its own database and contracts:

- **`flight-booking-service` (`flight_db`)**: airline/PNR adapters, seat holds, fare expiry.
- **`transfer-booking-service` (`transfer_db`)**: pickup/drop-off scheduling, driver/partner dispatch.
- **`activity-booking-service` (`activity_db`)**: time-slot capacity, ticket vouchers.

Each vertical reuses existing platform services via documented interfaces:
- `identity-service` for user auth/RBAC.
- `payment-service` gRPC for authorize/capture/void/refund with its own unique `operation_id` prefix.
- `staywise.events` RabbitMQ exchange for publishing `flight.*`, `transfer.*`, `activity.*` events consumed independently by `notification-service` and analytics.

## Composing Multi-Product Trips

Introduce a separate **`trip-service` (`trip_db`)** above individual vertical booking services rather than overloading `booking-service`:

```mermaid
flowchart LR
  GW[API Gateway] --> TRIP[Trip / Itinerary Service]
  TRIP -->|REST/gRPC + Saga| BK[Hotel Booking Service]
  TRIP -->|REST/gRPC + Saga| FL[Flight Booking Service]
  TRIP -->|REST/gRPC + Saga| TR[Transfer Service]
  TRIP -->|Outbox → AMQP| MQ((staywise.events))
```

- `trip-service` stores only the itinerary grouping, product booking IDs, and trip-level Saga state.
- Each vertical booking service retains sole ownership of its own inventory, pricing snapshot, cancellation rules, and lifecycle events.

## Other Low-Friction Extensions

- **Reviews & Ratings Service**: consumes `booking.confirmed` / check-out completion events; emits rating summaries consumed by `search-service`.
- **Wishlist / Saved Hotels**: simple CRUD service owning `wishlist_db`.
- **Analytics Read Model**: subscribes to `#` on `staywise.events` with its own Inbox table.
- **RS256/JWKS & mTLS**: upgrade path documented in [ADR-004](../decisions/004-internal-auth-and-route-separation.md) and [ADR-005](../decisions/005-auth-tokens-and-passwords.md).
- **Separate Postgres Containers / Kubernetes**: swap `DATABASE_URL` per service without schema or code changes.
