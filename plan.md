# StayWise — Phased Implementation Plan

> Execution plan aligned with [requirement.md](./requirement.md), updated per user direction: **all services use Node.js + TypeScript + Express.js** (no Go, no Fastify) and **no automated test cases** are written.
>
> **Working protocol:** Only one phase is executed at a time. Each phase ends with working builds, running containers, updated docs/ADRs, and verification commands. **Do not start the next phase until explicit user go-ahead.** Keep code comments minimal—only where intent or a trade-off is non-obvious.

## Progress

| Phase | Deliverable | Status |
|---|---|---|
| 0 | Architecture decisions, monorepo skeleton, local infra (PostgreSQL, RabbitMQ, Redis) | Done |
| 1 | API Gateway + Identity Service + Hotel Catalog Service (Node.js/TS + Express.js) | Done |
| 2 | Catalog Outbox publishing + Search Service projection (Node.js/TS + Express.js) | Done |
| 3 | Availability Service (Node.js/TS gRPC + manager inventory Express HTTP) | Pending |
| 4 | Pricing Service (Node.js/TS gRPC) | Pending |
| 5 | Search integration (batched gRPC to Availability & Pricing) | Pending |
| 6 | Booking Service (Saga orchestrator) + Payment Service (mock gRPC) | Pending |
| 7 | Notification Service + reliable RabbitMQ (Inbox, retry, DLQ) | Pending |
| 8 | Cancellation workflow + Saga recovery worker | Pending |
| 9 | Observability (OpenTelemetry, Jaeger, Prometheus, Grafana) + failure labs | Pending |
| 10 | Hardening, contract checks, and optional extension design | Pending |

## Target Topology

```mermaid
flowchart LR
  Client[Client / API Tool] -->|REST /api/v1| GW[API Gateway<br/>Node/TS Express]

  GW -->|REST| ID[Identity<br/>Node/TS Express]
  GW -->|REST| CAT[Hotel Catalog<br/>Node/TS Express]
  GW -->|REST| SRCH[Search<br/>Node/TS Express]
  GW -->|REST| BK[Booking<br/>Node/TS Express]
  GW -.->|REST manager only| AVAIL[Availability<br/>Node/TS Express]

  BK -->|REST snapshot| CAT
  BK -->|gRPC| PR[Pricing<br/>Node/TS gRPC]
  BK -->|gRPC| AVAIL
  BK -->|gRPC| PAY[Payment<br/>Node/TS gRPC]

  SRCH -->|gRPC batch| AVAIL
  SRCH -->|gRPC batch| PR

  CAT -->|Outbox → AMQP| MQ((RabbitMQ<br/>staywise.events))
  BK -->|Outbox → AMQP| MQ
  PAY -.->|Outbox → AMQP| MQ
  AVAIL -.->|Outbox → AMQP| MQ

  MQ -->|AMQP| SRCH
  MQ -->|AMQP| NOTIF[Notification<br/>Node/TS]
```

**Data ownership rule:** One PostgreSQL server locally with separate databases and credentials per service (`identity_db`, `catalog_db`, `search_db`, `availability_db`, `pricing_db`, `booking_db`, `payment_db`, `notification_db`). Zero cross-service DB queries. Redis is used only by API Gateway (rate limiting/cache).

**Non-negotiable guardrails:**
- Integer minor units + ISO currency code for all money (no floats).
- Half-open stay date intervals `[checkIn, checkOut)`.
- Never trust client prices/availability at checkout.
- No business logic or checkout orchestration in API Gateway.
- Every remote call has timeouts/deadlines, request/correlation IDs, and explicit error mapping.
- Idempotency keys on mutating requests/RPCs; `eventId` Inbox deduplication on consumers.
- Never treat a timeout as a confirmed failure—reconcile status before compensating.
- Secrets only via env vars; `.env.example` holds placeholders only.

---

## Phase 0 — Architecture, Skeleton & Local Infrastructure

**Learning focus:** Service boundaries, monorepo layout without shared domain coupling, local infrastructure orchestration.

**Deliverables:**
- Monorepo directories (`apps/api-gateway`, `services/*`, `contracts/{proto,events}`, `infrastructure/{postgres,rabbitmq,redis,observability}`, `docs/{architecture,decisions,runbooks}`, `scripts/`).
- `docker-compose.yml` running PostgreSQL (per-service DBs + least-privilege users), RabbitMQ (`staywise.events` topic exchange via `rabbitmq-init`), and Redis with named volumes and health checks.
- `.env.example`, root `Makefile`, root `README.md`, baseline architecture docs, and ADRs 001–004.

**Exit criteria:** Healthy infra, DB isolation verified, RabbitMQ exchange created, Redis responding.

---

## Phase 1 — API Gateway, Identity & Hotel Catalog

**Learning focus:** Edge concerns vs domain ownership, JWT auth + RBAC + resource ownership, service-owned migrations, REST error conventions.

**Services touched:** `api-gateway`, `identity-service`, `hotel-catalog-service` (all Node.js/TS + Express.js).

**Scope:**
- **Shared REST conventions:** `/api/v1` prefix, standard error envelope (`code`, `message`, `details`, `requestId`), `x-request-id` / `x-correlation-id` propagation, timeouts, payload limits, `/health/live` & `/health/ready`, graceful shutdown.
- **Identity Service:** `register`, `login`, `refresh` (rotation + reuse detection), `logout`, `GET /users/me`. `bcryptjs` password hashing, roles (`GUEST`, `HOTEL_MANAGER`, `ADMIN`), HS256 JWT access tokens + SHA-256 hashed refresh sessions in `identity_db`.
- **Hotel Catalog Service:** `POST/GET/PATCH /hotels`, `POST /hotels/{id}/publish`, `POST/PATCH /hotels/{id}/room-types`, plus internal `GET /internal/v1/hotels/{hotelId}/room-types/{roomTypeId}/snapshot`. Independently verifies JWT, roles, and manager ownership.
- **API Gateway:** Express proxy routing to Identity & Catalog, JWT check on protected routes, request ID injection, Redis-backed rate limiting, blocks `/internal/*`.
- **Contracts & Docs:** OpenAPI specs, Dockerfiles, service READMEs, deterministic seed users and sample hotels.

**Verification:** `tsc` typecheck/build, `make up && make migrate && make seed`, and live `curl` checks through Gateway.

**Exit criteria:** Register → login → refresh → create hotel/room types → publish flow works via Gateway.

---

## Phase 2 — Catalog Outbox Publishing & Search Projection

**Learning focus:** Transactional Outbox Pattern, RabbitMQ topic exchange, eventual consistency, CQRS-style read model, Inbox deduplication.

**Services touched:** `hotel-catalog-service`, `search-service` (Node.js/TS + Express.js), `contracts/events/`, `infrastructure/rabbitmq/`.

**Scope:**
- Standard event envelope + JSON schemas for `catalog.hotel.published`, `catalog.hotel.updated`, `catalog.room_type.created`, `catalog.room_type.updated`.
- Catalog `outbox_events` table written inside the same DB transaction as hotel/room-type mutations; background publisher with publisher confirms and bounded backoff.
- Search Service PostgreSQL read model + `inbox_events` deduplication table, manual ack AMQP consumer, replay-safe upsert handlers.
- Express route `GET /api/v1/hotels/search` returning published candidates (proxied via Gateway).

**Exit criteria:** Hotel changes in Catalog propagate asynchronously to Search; stopping/restarting RabbitMQ does not lose events.

---

## Phase 3 — Availability Service (Node.js/TS gRPC + Inventory Concurrency)

**Learning focus:** Protobuf/gRPC server in Node.js, atomic multi-night inventory locking, preventing overbooking, hold expiration.

**Services touched:** `availability-service` (Node.js/TS + gRPC + Express.js), `contracts/proto/availability/v1/`.

**Scope:**
- Proto: `CheckAvailability`, `HoldRooms`, `ConfirmHold`, `ReleaseReservation`, `GetReservationStatus`.
- `availability_db`: per `(hotel_id, room_type_id, stay_date)` inventory, holds (`HELD` → `CONFIRMED` → `RELEASED` / `EXPIRED`), idempotency/operations table, audit log, outbox for `availability.reservation.expired`.
- `[checkIn, checkOut)` night expansion inside a single transaction with `SELECT ... FOR UPDATE` in deterministic date order. Configurable hold TTL (default 10m).
- Background expiry worker releasing stale holds.
- Manager Express HTTP API: `PUT/GET /api/v1/hotels/{hotelId}/room-types/{roomTypeId}/inventory` via Gateway.

**Exit criteria:** Manager can manage nightly inventory; concurrent holds cannot oversell rooms.

---

## Phase 4 — Pricing Service (Node.js/TS gRPC)

**Learning focus:** Protobuf codegen for TypeScript, integer-minor-unit money math, quote calculation & expiry snapshots.

**Services touched:** `pricing-service` (Node.js/TS + gRPC + Express.js), `contracts/proto/pricing/v1/`.

**Scope:**
- Proto: `GetQuote`, `GetQuotesForSearch`, `GetCancellationAmount`.
- `pricing_db`: rate plans, seasonal/nightly overrides, taxes/fees rules, cancellation policy rules, persisted quote snapshots with expiry.
- Integer minor units (`amountMinor`, ISO `currency`), explicit rounding rules, deterministic cancellation refund calculation.
- Internal/admin Express HTTP endpoints: `POST /api/v1/quotes`, `GET /api/v1/quotes/{quoteId}`.
- Seed rate plans matching seeded Catalog hotels/room types.

**Exit criteria:** Pricing Service produces authoritative, repeatable quotes and cancellation amounts over gRPC.

---

## Phase 5 — Search Integration (Batched gRPC)

**Learning focus:** Node.js gRPC fan-out with batching, deadlines, partial-failure handling, circuit breaker milestone.

**Services touched:** `search-service`, `api-gateway`.

**Scope:**
- Update `GET /api/v1/hotels/search` and add `GET /api/v1/hotels/{hotelId}/availability`.
- Batched gRPC calls to Availability (`CheckAvailability`) and Pricing (`GetQuotesForSearch`)—never sequential per-hotel calls.
- Filters & sorting: destination, dates, adults/rooms, price range, rating, amenities, property type.
- Explicit notice that final price/availability is revalidated during checkout.
- Deadlines, bounded concurrency, graceful degradation, and a circuit breaker around a critical synchronous dependency.

**Exit criteria:** Guest search returns live availability and indicative totals using batched gRPC.

---

## Phase 6 — Booking Service (Saga Orchestrator) & Payment Service

**Learning focus:** Saga orchestration, gRPC coordination, idempotent checkout, mock payment state machine, timeout reconciliation.

**Services touched:** `booking-service` (Node.js/TS + Express.js + gRPC clients), `payment-service` (Node.js/TS + gRPC), `contracts/proto/payment/v1/`, `contracts/events/`, `api-gateway`.

**Scope:**
- **Payment Service:** `AuthorizePayment`, `CapturePayment`, `VoidAuthorization`, `RefundPayment`, `GetPaymentStatus`. State machine `INITIATED → AUTHORIZED → CAPTURED`, `AUTHORIZED → VOIDED`, `CAPTURED → REFUNDED`. Mock token with deterministic outcomes (success, decline, timeout, error). Operation-level idempotency + outbox for `payment.*`.
- **Booking Service:** Express routes `POST /api/v1/bookings` (`Idempotency-Key`), `GET /api/v1/bookings/{bookingId}`, `GET /api/v1/users/me/bookings` (owner/admin only). Persists bookings, immutable snapshots, `saga_instances` + `saga_steps`, idempotency records, `outbox_events`.
- **Checkout Saga:** validate & persist `PENDING` → REST Catalog snapshot → gRPC `Pricing.GetQuote` → gRPC `Availability.HoldRooms` → gRPC `Payment.AuthorizePayment` → gRPC `Availability.ConfirmHold` → gRPC `Payment.CapturePayment` → mark `CONFIRMED` + outbox `booking.confirmed` in one transaction.
- **Compensations & reconciliation:** release hold on auth failure; inspect reservation & void auth on confirm failure; release + void on definitive capture failure; call `GetPaymentStatus` on capture timeout before retrying or compensating.

**Exit criteria:** End-to-end checkout completes and compensates reliably across Node.js services.

---

## Phase 7 — Notification Service & Reliable Event Pipeline

**Learning focus:** RabbitMQ durability, manual acks, bounded delayed retries with exponential backoff, Dead Letter Queues (DLQ), Inbox deduplication, replay safety.

**Services touched:** `notification-service` (Node.js/TS), `infrastructure/rabbitmq/`, outbox publishers where pending.

**Scope:**
- Retry queues (TTL + dead-letter routing for bounded exponential backoff) and DLQ per consumer queue.
- Notification Service consumes `booking.confirmed`, `booking.cancelled`, `booking.failed`, writes `inbox_events` (`eventId` PK) + `notification_attempts` in one transaction, sends to simulated adapter (structured log or local mail sink).
- Runbook (`docs/runbooks/rabbitmq-dlq.md`): inspect queues, diagnose poison messages, replay from DLQ safely.

**Exit criteria:** Async notifications are durable, deduplicated, observable in RabbitMQ, and recoverable from DLQ.

---

## Phase 8 — Cancellation Workflow & Saga Recovery Worker

**Learning focus:** Compensating an already-confirmed business workflow, refund coordination, crash recovery of in-flight Sagas.

**Services touched:** `booking-service`, `pricing-service`, `availability-service`, `payment-service`, `notification-service`.

**Scope:**
- `POST /api/v1/bookings/{bookingId}/cancel` (owner/admin only).
- States: `CONFIRMED → CANCELLATION_PENDING → CANCELLED | CONFIRMED`.
- Cancellation Saga: eligibility & `Pricing.GetCancellationAmount` → `Payment.RefundPayment` → `Availability.ReleaseReservation` → mark `CANCELLED` + outbox `booking.cancelled`.
- Saga Recovery Worker in Booking Service: periodically scans incomplete `PENDING` / `CANCELLATION_PENDING` Sagas, inspects remote statuses, and resumes or compensates idempotently.
- Runbook (`docs/runbooks/saga-recovery.md`).

**Exit criteria:** Cancellations are consistent and crash-interrupted Sagas self-recover cleanly.

---

## Phase 9 — Observability & Failure Labs

**Learning focus:** End-to-end distributed tracing, RED/domain metrics, structured logs, reproducible fault-injection drills.

**Services touched:** All services + `infrastructure/observability/` + `docker-compose.yml`.

**Scope:**
- OpenTelemetry context propagation across Express REST, gRPC metadata, and RabbitMQ headers.
- Jaeger (or Tempo), Prometheus, Grafana dashboards.
- Metrics for HTTP/gRPC count/latency/errors, queue depth, Saga duration/outcomes, holds/expiries, payment outcomes, outbox backlog.
- Failure lab drills documented in `docs/runbooks/failure-labs.md` (RabbitMQ outage, payment timeout, last-room contention, duplicate request/event, mid-Saga crash, slow Search dependency).

**Exit criteria:** Single trace/correlation ID follows a booking across Gateway, REST, gRPC, and RabbitMQ; Grafana shows live metrics.

---

## Phase 10 — Hardening & Extension Design

**Learning focus:** Contract checks, documentation completeness, clean-clone onboarding, future travel vertical readiness.

**Scope:**
- OpenAPI, `.proto` backward-compatibility, and event schema checks.
- Security review: port exposure, JWT claims, env validation, payload limits, rate limits.
- Clean-clone verification (`make reset` → `make up` → `make migrate` → `make seed`).
- Finalize READMEs, diagrams, runbooks, ADR index, and `docs/architecture/extensions.md`.

**Exit criteria:** Repository is self-contained, verified manually end-to-end, and ready for future extensions.
