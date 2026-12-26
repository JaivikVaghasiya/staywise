# StayWise — Hotel & Travel Booking Platform

> Product and technical requirements for a microservices learning project.
>
> **Primary learning goal:** understand how independently deployable services coordinate a real business workflow using REST, gRPC, RabbitMQ, Docker, and distributed-systems patterns.

## 1. Project overview

Build **StayWise**, a hotel booking platform that lets guests search hotels, check room availability, receive a price quote, reserve rooms, pay, and receive booking notifications. Hotel managers can manage hotel information, room types, and inventory.

The first release focuses on **hotel stays**. The architecture should leave room for flights, airport transfers, activities, and travel packages, but those are extensions—not reasons to complicate the first release.

This is a backend- and architecture-focused learning project. A frontend is optional. The system must be usable through OpenAPI/Swagger, curl, or an API client such as Bruno or Postman.

### 1.1 Learning outcomes

By completing the project, the developer should be able to explain and demonstrate:

- Service boundaries, ownership, and independent deployment.
- Synchronous REST communication and when it is appropriate.
- Synchronous cross-language gRPC communication with Protocol Buffers.
- Asynchronous event-driven communication through RabbitMQ.
- Database-per-service and data consistency without cross-service database queries.
- Saga orchestration and compensating actions.
- Transactional Outbox and reliable event publication.
- Idempotency, retries, deadlines, timeouts, circuit breakers, and duplicate delivery.
- Eventual consistency and recovery from partial failures.
- Docker-based local deployment, observability, testing, and debugging.

## 2. Scope

### 2.1 MVP features

1. Register and authenticate guests and hotel managers.
2. Create and manage hotels, room types, room descriptions, amenities, and images (store image URLs only in the MVP).
3. Search hotels by destination, stay dates, guest count, and room count.
4. Filter search results by price range, rating, amenities, and property type where data is available.
5. Check inventory for every night in a requested stay.
6. Calculate a quote containing nightly prices, taxes, fees, discounts, currency, and quote expiry.
7. Create a booking with an inventory hold.
8. Simulate payment authorization, capture, void, and refund. Do not integrate real payment credentials in the MVP.
9. Confirm or reject a booking through a durable orchestration workflow.
10. Publish booking events and send simulated email notifications asynchronously.
11. Allow guests to view their bookings and request cancellation according to a basic cancellation policy.
12. Allow hotel managers to update property information and room inventory for properties they manage.

### 2.2 Explicitly out of scope for the first release

- Real payment gateway or storage of card numbers/CVV.
- Real email/SMS provider integration; use a local mail sink, log output, or mock adapter.
- Flights, trains, car rentals, travel packages, and activity reservations.
- Multi-currency foreign exchange conversion. A quote has one explicit currency.
- Kubernetes, service mesh, multi-region deployment, and production cloud infrastructure.
- Full-text search infrastructure such as Elasticsearch/OpenSearch. Start with PostgreSQL-backed search projections.
- Complex loyalty programs, coupons, dynamic yield management, and multi-property chains.

These can be added as later learning exercises.

## 3. Actors and roles

| Actor | Capabilities |
|---|---|
| Guest | Register, sign in, search hotels, view availability and quotes, create bookings, view own bookings, cancel eligible bookings. |
| Hotel manager | Manage assigned hotels, room types, and room inventory. Cannot manage another manager's property. |
| Platform admin | Manage users and properties, inspect operational records, and perform support actions. |
| Internal service | Authenticate through the configured internal service mechanism and call only documented service interfaces. |

Authorization must be enforced by services, not only hidden in the frontend or API Gateway.

## 4. Architecture principles

1. Each service owns its business logic and persistence.
2. A service must never read or write another service's database directly.
3. Use REST for external APIs and selected internal request/response calls.
4. Use gRPC for low-latency, strongly typed internal request/response calls.
5. Use RabbitMQ for work that can happen asynchronously or fan out to independent consumers.
6. The API Gateway handles edge concerns; it must not become a business-logic layer or an orchestrator for checkout.
7. The Booking Service owns the booking workflow and is the Saga orchestrator.
8. Important state changes and their outgoing events must be committed using the Transactional Outbox Pattern.
9. Assume messages can be delivered more than once. Consumers must be idempotent.
10. Treat network calls as fallible. Every remote call needs a timeout/deadline and explicit error handling.
11. Use integer minor units for monetary values (for example, paise or cents), never floating-point arithmetic for money.
12. Prefer a modular, understandable implementation over premature abstraction.

## 5. Target service topology

The initial system contains nine independently runnable services. This is intentionally enough to demonstrate multiple communication styles without creating a service for every small data type.

| Service | Language/runtime | Main responsibility | Own data |
|---|---|---|---|
| API Gateway | Node.js + TypeScript + Fastify | Public entry point, routing, JWT validation, request IDs, rate limiting, API-level concerns | Redis for rate-limit/cache data if needed; no business database |
| Identity Service | Node.js + TypeScript + Fastify | Registration, login, refresh tokens, roles, account status | Users, credentials, refresh sessions |
| Hotel Catalog Service | Go + HTTP | Hotel, room type, amenities, policies, manager assignment, publication state | Hotels, room types, amenities, policies |
| Search Service | Go + HTTP | Search and filter hotels using a denormalized read model | Search projection populated from catalog events |
| Availability Service | Go + gRPC (plus manager-facing HTTP endpoints if needed) | Per-room-type, per-night inventory; holds, confirmations, releases, expiry | Inventory by date, reservation holds |
| Pricing Service | Node.js + TypeScript + gRPC | Quote calculation, nightly rate rules, taxes, fees, quote expiry, cancellation calculation | Rate plans, seasonal rates, tax/fee rules, quote records if persisted |
| Booking Service | Go + HTTP + gRPC clients | Booking lifecycle, checkout orchestration, Saga state, idempotency, cancellation | Bookings, Saga steps, idempotency records, outbox |
| Payment Service | Node.js + TypeScript + gRPC | Mock payment authorization, capture, void, refund, payment status | Payment attempts and transactions |
| Notification Service | Node.js + TypeScript | Consume events and send/log booking notifications | Notification attempts and delivery status (optional in MVP) |

### 5.1 Suggested monorepo layout

```text
staywise/
├── apps/
│   └── api-gateway/
├── services/
│   ├── identity-service/
│   ├── hotel-catalog-service/
│   ├── search-service/
│   ├── availability-service/
│   ├── pricing-service/
│   ├── booking-service/
│   ├── payment-service/
│   └── notification-service/
├── contracts/
│   ├── proto/
│   └── events/
├── infrastructure/
│   ├── rabbitmq/
│   ├── postgres/
│   ├── redis/
│   └── observability/
├── docs/
│   ├── architecture/
│   ├── decisions/
│   └── runbooks/
├── scripts/
├── docker-compose.yml
├── Makefile
└── README.md
```

Each service must have its own README, Dockerfile, configuration, migrations, tests, and run instructions. Shared folders should contain contracts and infrastructure—not shared domain logic that makes services deploy together.

## 6. Communication design

### 6.1 Communication matrix

| Caller | Callee | Protocol | Reason |
|---|---|---|---|
| Guest/client | API Gateway | REST/HTTP | Public API boundary |
| API Gateway | Identity, Catalog, Search, Booking | REST/HTTP | Route public requests to service APIs |
| Booking Service | Hotel Catalog Service | REST/HTTP | Validate hotel/room type and obtain canonical booking snapshot data |
| Search Service | Availability Service | gRPC | Batch availability lookup for a set of candidate room types and stay dates |
| Search Service | Pricing Service | gRPC | Batch indicative price calculation for search results |
| Booking Service | Pricing Service | gRPC | Recalculate an authoritative quote during checkout |
| Booking Service | Availability Service | gRPC | Hold, confirm, release, and inspect inventory reservations |
| Booking Service | Payment Service | gRPC | Authorize, capture, void, inspect, and refund a payment |
| Catalog Service | RabbitMQ | AMQP | Publish hotel and room-type changes through an outbox publisher |
| Booking Service | RabbitMQ | AMQP | Publish booking lifecycle events through an outbox publisher |
| Search Service | RabbitMQ | AMQP consumer | Update its own search projection from catalog events |
| Notification Service | RabbitMQ | AMQP consumer | React to booking events without blocking checkout |

Do not route internal service-to-service calls back through the public API Gateway. Use Docker's internal DNS/service names for local service discovery.

### 6.2 REST requirements

- Public API prefix: `/api/v1`.
- JSON request/response format.
- Validate input at the receiving service.
- Use consistent error objects with a stable machine-readable `code`, human-readable `message`, optional `details`, and `requestId`.
- Use correct HTTP status codes; do not return HTTP 200 for failed operations.
- Set explicit client timeouts and request size limits.
- Propagate a correlation/request ID across calls.
- Keep public and internal endpoints clearly separated. Internal endpoints must not be exposed accidentally through the Gateway.
- Publish OpenAPI specifications for public REST endpoints.

### 6.3 gRPC requirements

Store `.proto` files in `contracts/proto`. Generate clients/servers from those contracts; do not hand-maintain duplicate request/response structs across services.

Minimum RPCs:

**Availability Service**

- `CheckAvailability`
- `HoldRooms`
- `ConfirmHold`
- `ReleaseReservation`
- `GetReservationStatus`

**Pricing Service**

- `GetQuote`
- `GetQuotesForSearch`
- `GetCancellationAmount`

**Payment Service**

- `AuthorizePayment`
- `CapturePayment`
- `VoidAuthorization`
- `RefundPayment`
- `GetPaymentStatus`

Requirements:

- Use deadlines on every client call.
- Propagate cancellation where appropriate.
- Define and document gRPC status-code mapping.
- Add server/client interceptors for request IDs, structured logs, metrics, and internal authentication metadata.
- Make mutating RPCs idempotent using operation IDs/idempotency keys.
- Keep `.proto` evolution backward-compatible: do not reuse removed field numbers; reserve removed fields; add fields with new numbers.
- Demonstrate at least one Go client calling a Node.js gRPC server and one Go gRPC server.

### 6.4 RabbitMQ requirements

Use a durable topic exchange named `staywise.events`.

Initial routing keys:

```text
catalog.hotel.published
catalog.hotel.updated
catalog.room_type.created
catalog.room_type.updated
booking.created
booking.confirmed
booking.cancelled
booking.failed
payment.authorized
payment.captured
payment.failed
availability.reservation.expired
```

Initial consumers:

- Search Service consumes catalog hotel and room-type events to maintain its read model.
- Notification Service consumes booking lifecycle events.
- Additional consumers (analytics, audit, travel add-ons) may be introduced later.

Requirements:

- Durable exchange and queues; persistent messages for business events.
- Publisher confirms.
- Manual consumer acknowledgements.
- Dead-letter exchange/queue for messages that exceed the retry policy or are permanently invalid.
- Bounded retries with exponential backoff (use retry queues or a documented delayed-retry mechanism; do not hot-loop/requeue forever).
- Consumer idempotency using `eventId` and an Inbox/deduplication table.
- Versioned event envelope and schema.
- Do not publish sensitive credentials, payment secrets, or personal data not needed by consumers.
- Keep event handlers safe to replay.

Standard event envelope:

```json
{
  "eventId": "uuid",
  "eventType": "booking.confirmed",
  "eventVersion": 1,
  "occurredAt": "2026-12-26T12:00:00Z",
  "producer": "booking-service",
  "correlationId": "uuid",
  "data": {
    "bookingId": "uuid"
  }
}
```

The example is illustrative. Define a schema for every event in `contracts/events` and document which fields are required.

## 7. Core business workflows

### 7.1 Hotel and room setup

1. A hotel manager authenticates.
2. The manager creates a hotel and room types through the Gateway.
3. Catalog validates manager ownership and stores the property data.
4. Catalog writes a corresponding outbox event in the same database transaction as the data change.
5. An outbox publisher delivers the event to RabbitMQ.
6. Search consumes the event and updates its own denormalized read model.

A hotel must be published/active before it appears in guest search results.

### 7.2 Hotel search

Example request:

```http
GET /api/v1/hotels/search?destination=Goa&checkIn=2027-01-10&checkOut=2027-01-13&adults=2&rooms=1
```

Search Service must:

1. Validate destination, date range, guests, and room count.
2. Query its local search projection for candidate hotels/room types.
3. Batch-check availability and obtain indicative prices through gRPC (do not call each candidate sequentially).
4. Apply filters and sort the results.
5. Return hotel summary, room type summary, indicative total price, currency, and an explicit note that final price/availability is revalidated during booking.

Do not make Search Service query Catalog's database. Search projection data is eventually consistent and updated by catalog events.

### 7.3 Checkout and booking creation

The Booking Service is the Saga orchestrator. The Gateway must not coordinate this workflow.

Suggested flow:

1. Client sends `POST /api/v1/bookings` with an `Idempotency-Key`.
2. Booking Service validates the guest identity and request, creates a `PENDING` booking/Saga record, and persists the idempotency key.
3. Booking Service calls Catalog over REST to validate that the hotel and room type exist and are bookable; persist a snapshot of important display/policy details needed for the booking record.
4. Booking Service calls Pricing over gRPC to generate a fresh authoritative quote. Never trust a price sent by the client or an old search result.
5. Booking Service calls Availability over gRPC to place a time-limited room hold covering every night in the stay.
6. Booking Service calls Payment over gRPC to authorize the mock payment method/token.
7. Booking Service calls Availability to confirm the hold.
8. Booking Service calls Payment to capture the authorized amount.
9. Booking Service marks the booking `CONFIRMED` and writes `booking.confirmed` to its outbox in the same database transaction.
10. Outbox publisher sends the event to RabbitMQ. Notification Service handles it independently.
11. The client receives the booking identifier and current status. It must not wait for notification delivery.

Persist Saga progress after every meaningful step. On restart, a recovery worker must be able to inspect incomplete workflows and either resume safely or compensate safely.

### 7.4 Failure and compensation rules

The checkout Saga must handle at least these cases:

| Failure | Expected behavior |
|---|---|
| Catalog says room type is invalid/inactive | Reject booking; no inventory or payment side effect |
| Quote is expired or no longer valid | Requote or reject with a clear retriable error; do not charge |
| No inventory available | Mark booking rejected/failed; no payment side effect |
| Inventory hold succeeds but payment authorization fails | Release the inventory hold; mark booking failed |
| Payment authorization succeeds but inventory confirmation fails | Determine reservation state; release/expire inventory safely and void authorization |
| Payment capture fails definitively | Release confirmed inventory and void authorization when possible; mark booking failed |
| Payment capture times out with an unknown result | Query payment status using the stable operation ID before retrying or compensating |
| Booking Service restarts mid-Saga | Recovery worker resumes or compensates from persisted Saga state |
| RabbitMQ is unavailable after booking confirmation | Keep the outbox row pending; publish when RabbitMQ recovers |
| Confirmation event is delivered twice | Consumer deduplicates by `eventId`; no duplicate notification side effect |

Important: a timeout does not prove that a remote operation failed. Always reconcile ambiguous outcomes with an idempotent status lookup before taking a potentially destructive compensating action.

### 7.5 Inventory model and date rules

- Inventory is tracked per `hotelId`, `roomTypeId`, and calendar night.
- A stay occupies nights in the half-open interval `[checkIn, checkOut)`. The checkout date is not charged as a night.
- A room hold must reserve the requested quantity for every night atomically. It must never partially reserve a multi-night stay.
- Use a database transaction and row locking or an equivalent concurrency-safe strategy to prevent overbooking.
- Holds have an expiry time (initial suggestion: 10 minutes; make it configurable).
- Confirmed reservations consume inventory until released/cancelled according to the business rules.
- Expired holds must be released by a background worker and emit `availability.reservation.expired` where useful.
- Every mutation accepts a stable operation/idempotency identifier.
- Add a concurrency test where multiple requests compete for the last available room; the sold quantity must never exceed inventory.

### 7.6 Payment model

The MVP uses a mock payment provider. It must support deterministic test outcomes such as success, decline, timeout, and provider error.

Payment states:

```text
INITIATED -> AUTHORIZED -> CAPTURED
                  |             |
                  v             v
                VOIDED        REFUNDED (full or partial)
```

- Store only a mock payment token/reference, not card data.
- Use a stable idempotency key for each authorize/capture/void/refund operation.
- Store amounts as integer minor units and include a currency code.
- Record provider-like references and operation outcomes for debugging.
- Make payment status queryable after ambiguous timeouts.

### 7.7 Cancellation

MVP cancellation behavior:

1. Guest requests cancellation of their own confirmed booking.
2. Booking Service checks cancellation eligibility and calculates the refundable amount through Pricing Service.
3. Booking Service coordinates refund and inventory release using a persisted workflow.
4. Booking is marked `CANCELLED` only when the required operations reach a consistent terminal outcome.
5. Publish `booking.cancelled` using the Outbox Pattern.

Define one simple policy initially (for example, full refund before a configurable cutoff and no refund after it). Make the policy explicit in data/API responses. Do not hardcode policy decisions in the Gateway.

## 8. State models

### 8.1 Booking states

Minimum states:

```text
PENDING
  ├──> CONFIRMED
  ├──> FAILED
  ├──> REJECTED
  └──> EXPIRED

CONFIRMED
  └──> CANCELLATION_PENDING
          ├──> CANCELLED
          └──> CONFIRMED (if cancellation safely fails and is recoverable)
```

Document permitted transitions and enforce them in Booking Service. Avoid arbitrary state updates from generic CRUD endpoints.

### 8.2 Availability reservation states

```text
HELD -> CONFIRMED -> RELEASED
  ├──> EXPIRED
  └──> RELEASED
```

All state transitions must be idempotent and checked against current state.

## 9. Data ownership and persistence

Use PostgreSQL for service-owned relational data. For local learning, services may run against one PostgreSQL container with separate databases and separate credentials; later, split them into separate containers to simulate isolated infrastructure. Logical ownership must be enforced from day one.

Suggested ownership (adjust schemas as implementation evolves):

- Identity: users, roles, credentials, refresh sessions.
- Catalog: hotels, addresses, room types, amenities, photos (URLs), cancellation policies, manager-property assignments.
- Search: denormalized hotel/room-type documents and consumed-event checkpoints.
- Availability: nightly inventory, reservations/holds, inventory adjustment audit.
- Pricing: rate plans, seasonal/nightly rules, fees, taxes, quote snapshots.
- Booking: bookings, booked guest details, price snapshots, Saga instances/steps, idempotency records, outbox records.
- Payment: payment operations, authorization/capture/refund records, idempotency records.
- Notification: inbox/deduplication records, notification attempts/status.

Use Redis selectively for cache, rate limiting, or short-lived data. Redis must not be the only durable record of a booking, payment, or inventory reservation.

Each service owns its migrations. Never run a single shared migration set that modifies every service's tables.

## 10. API requirements

Public endpoints are examples of the expected surface; refine request/response details in OpenAPI before implementation.

### Identity Service

```text
POST /api/v1/auth/register
POST /api/v1/auth/login
POST /api/v1/auth/refresh
POST /api/v1/auth/logout
GET  /api/v1/users/me
```

### Hotel Catalog Service

```text
POST   /api/v1/hotels
GET    /api/v1/hotels/{hotelId}
PATCH  /api/v1/hotels/{hotelId}
POST   /api/v1/hotels/{hotelId}/publish
POST   /api/v1/hotels/{hotelId}/room-types
PATCH  /api/v1/hotels/{hotelId}/room-types/{roomTypeId}
```

### Search Service

```text
GET /api/v1/hotels/search
GET /api/v1/hotels/{hotelId}/availability
```

### Availability management

```text
PUT /api/v1/hotels/{hotelId}/room-types/{roomTypeId}/inventory
GET /api/v1/hotels/{hotelId}/room-types/{roomTypeId}/inventory
```

Guest booking workflows must use the Availability gRPC API, not direct database access.

### Pricing Service

```text
POST /api/v1/quotes
GET  /api/v1/quotes/{quoteId}
```

These may be internal/admin HTTP endpoints; checkout/search use gRPC.

### Booking Service

```text
POST /api/v1/bookings
GET  /api/v1/bookings/{bookingId}
GET  /api/v1/users/me/bookings
POST /api/v1/bookings/{bookingId}/cancel
```

A guest may only retrieve/cancel their own booking unless they have an authorized support/admin role.

## 11. Security requirements

- Hash passwords with a modern password hashing algorithm (Argon2id or bcrypt with an appropriate cost).
- Use short-lived access tokens and refresh-token rotation/revocation.
- Validate JWT signature, issuer, audience, expiry, and relevant claims.
- Enforce role and resource ownership checks inside the owning service.
- Do not commit secrets, private keys, or real credentials. Provide `.env.example` with safe placeholders.
- Do not log passwords, access tokens, refresh tokens, payment tokens, or sensitive personal data.
- Restrict internal service ports from host exposure unless needed for local debugging.
- Validate all external input and limit payload sizes.
- Use TLS in production deployment guidance; local Docker networking may use plain HTTP for development.
- Mock payment data only; never collect real card details in this project.

## 12. Reliability and operational requirements

### 12.1 Timeouts and retries

- Define bounded timeouts for all REST and gRPC calls.
- Use retries only for operations that are safe to retry or carry idempotency keys.
- Use exponential backoff with jitter and a maximum attempt count.
- Do not retry validation errors or other permanent failures.
- Avoid retry multiplication across multiple service layers.
- Add a circuit breaker around at least one critical synchronous dependency as a learning milestone.

### 12.2 Health and graceful shutdown

Every service must expose liveness and readiness checks. Readiness must reflect critical dependencies where appropriate without creating cascading health-check calls. On shutdown, stop accepting new work, finish or safely abandon in-flight work, acknowledge/requeue messages correctly, and close database/broker connections.

### 12.3 Observability

Implement progressively:

- Structured JSON logs with timestamp, service, severity, request ID, correlation ID, and trace ID.
- Distributed tracing with OpenTelemetry across Gateway, REST, gRPC, and RabbitMQ message headers.
- Metrics for HTTP/gRPC request count, latency, error rates, active requests, queue depth, consumer failures, Saga duration, booking outcomes, inventory holds, and payment outcomes.
- Local trace UI (Jaeger or equivalent), Prometheus, and Grafana dashboards.
- Never put access tokens or sensitive guest/payment data in telemetry attributes.

## 13. Docker and local development

- Every service has its own multi-stage Dockerfile where practical.
- Use Docker Compose for local orchestration.
- Use named volumes for persistent local databases and RabbitMQ data.
- Define health checks and dependency readiness; do not rely only on container start order.
- Use internal Docker network DNS names, not `localhost`, for container-to-container calls.
- Keep ports, credentials, and URLs configurable through environment variables.
- Provide a one-command local startup and documented migration/seed commands.
- Provide deterministic seed data: destinations, hotels, room types, seasonal rates, inventory, and test users.
- Include a reset script for local disposable data.

## 14. Testing requirements

### Unit tests

- Domain validation and booking state transitions.
- Price calculation and rounding.
- Cancellation policy calculation.
- Inventory date-range and quantity calculations.
- Saga decision/compensation logic.
- Idempotency behavior.

### Integration tests

- Each service against its own real test database.
- gRPC client/server contract tests.
- RabbitMQ publisher/consumer tests including ack, retry, and DLQ behavior.
- Outbox publisher tests with broker interruption and recovery.
- API Gateway routing and authorization tests.

### End-to-end tests

- Successful search and booking.
- No inventory available.
- Payment declined after inventory hold; verify inventory is released.
- Payment capture timeout with unknown outcome; verify reconciliation before compensation.
- Duplicate booking request with the same idempotency key; verify one booking/payment operation.
- Duplicate event delivery; verify one notification side effect.
- RabbitMQ unavailable after confirmation; verify eventual event publication from the outbox.
- Concurrent requests for the final room; verify no overbooking.
- Booking cancellation and refund.

Use Testcontainers or Docker Compose-based test dependencies where appropriate. Do not mock every dependency in all tests; some tests must exercise real infrastructure behavior.

## 15. Acceptance criteria for the first complete version

The MVP is considered complete when:

1. All services run independently and through Docker Compose.
2. A hotel manager can create and publish a hotel with room types and inventory.
3. Catalog events update the Search Service projection asynchronously.
4. A guest can search with destination and date parameters and receive availability/indicative pricing.
5. Checkout uses REST, gRPC, and the Booking Service Saga.
6. Concurrent inventory reservations cannot oversell rooms.
7. Payment is simulated with authorize/capture/void/refund operations and idempotency.
8. A confirmed booking emits an event through the Transactional Outbox.
9. Notification Service consumes the event asynchronously and deduplicates it.
10. Required failure and recovery scenarios have automated tests and documented expected behavior.
11. A single trace/correlation ID can be followed through the checkout flow.
12. A new developer can start the system and run the documented tests from the README.

## 16. Development phases

Build one milestone at a time. Do not generate all services in one pass.

| Phase | Deliverable | Main learning focus |
|---|---|---|
| 0 | Architecture decisions, repository skeleton, local Docker Compose for PostgreSQL/RabbitMQ/Redis | Boundaries and local infrastructure |
| 1 | API Gateway + Identity + Hotel Catalog | REST, JWT, authorization, migrations, service ownership |
| 2 | Search projection + Catalog event publishing | RabbitMQ, Outbox, eventual consistency, read models |
| 3 | Availability Service | Inventory concurrency, date ranges, holds, gRPC server in Go |
| 4 | Pricing Service | Money, quote snapshots, Node.js gRPC server |
| 5 | Search integration | Search calling Availability and Pricing using batched gRPC |
| 6 | Booking Service + Payment Service | Cross-language gRPC, Saga orchestration, idempotency |
| 7 | Notification Service + reliable events | RabbitMQ consumers, Inbox, retries, DLQ |
| 8 | Cancellation and recovery | Compensation, refunds, Saga recovery worker |
| 9 | Observability and failure labs | OpenTelemetry, metrics, tracing, fault injection |
| 10 | Hardening and optional travel extensions | Contract testing, scaling, design trade-offs |

At the end of each phase, update the architecture diagrams, API/proto/event documentation, run instructions, tests, and Architecture Decision Records (ADRs).

## 17. Optional future extensions

Only after the hotel-booking MVP is reliable, consider:

- Flight, transfer, and activity booking as separate bounded contexts.
- A Trip/Itinerary Service that composes multiple independently reserved travel products.
- Reviews and ratings.
- Saved hotels and wish lists.
- Recommendation service consuming search/booking events.
- Analytics warehouse/read model.
- Multiple payment providers behind a Payment Adapter interface.
- Kubernetes deployment and service discovery comparison.
- Load testing and horizontal scaling experiments.

The extension must preserve service ownership and must not turn the Booking Service into a distributed monolith.
