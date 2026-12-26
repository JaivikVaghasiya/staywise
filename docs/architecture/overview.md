# StayWise — Architecture Overview

StayWise is a hotel booking platform built as nine independently runnable Node.js + TypeScript services (Express.js for HTTP) demonstrating REST, gRPC, RabbitMQ event-driven workflows, database-per-service ownership, Outbox/Inbox reliability, and Saga orchestration.

## System Topology

```mermaid
flowchart LR
  Client[Guest / Manager / API Client] -->|REST /api/v1| GW[API Gateway<br/>Node/TS Express]

  GW -->|REST| ID[Identity Service<br/>Node/TS Express]
  GW -->|REST| CAT[Hotel Catalog Service<br/>Node/TS Express]
  GW -->|REST| SRCH[Search Service<br/>Node/TS Express]
  GW -->|REST| BK[Booking Service<br/>Node/TS Express]
  GW -.->|REST manager only| AVAIL[Availability Service<br/>Node/TS Express]

  BK -->|REST snapshot| CAT
  BK -->|gRPC| PR[Pricing Service<br/>Node/TS gRPC]
  BK -->|gRPC| AVAIL
  BK -->|gRPC| PAY[Payment Service<br/>Node/TS gRPC]

  SRCH -->|gRPC batch| AVAIL
  SRCH -->|gRPC batch| PR

  CAT -->|Outbox → AMQP| MQ((RabbitMQ<br/>staywise.events))
  BK -->|Outbox → AMQP| MQ
  AVAIL -.->|Outbox → AMQP| MQ
  PAY -.->|Outbox → AMQP| MQ

  MQ -->|AMQP| SRCH
  MQ -->|AMQP| NOTIF[Notification Service<br/>Node/TS]

  GW --- REDIS[(Redis)]
```

## Service Boundaries & Data Ownership

| Service | Runtime | Responsibility | Owned Database |
|---|---|---|---|
| `api-gateway` | Node.js / TS / Express | Public entry point, routing, JWT validation, request IDs, rate limiting | None (Redis for rate limit/cache) |
| `identity-service` | Node.js / TS / Express | Registration, login, refresh-token rotation, roles, account status | `identity_db` |
| `hotel-catalog-service` | Node.js / TS / Express | Hotels, room types, amenities, policies, manager ownership, publish state | `catalog_db` |
| `search-service` | Node.js / TS / Express | Denormalized read model & search/filter API | `search_db` |
| `availability-service` | Node.js / TS / gRPC + Express | Per-night inventory, atomic holds, confirmations, releases, expiry | `availability_db` |
| `pricing-service` | Node.js / TS / gRPC + Express | Quotes, nightly rates, taxes/fees, quote expiry, cancellation refunds | `pricing_db` |
| `booking-service` | Node.js / TS / Express + gRPC | Booking lifecycle, checkout/cancellation Saga orchestrator, idempotency | `booking_db` |
| `payment-service` | Node.js / TS / gRPC | Mock payment auth, capture, void, refund, status reconciliation | `payment_db` |
| `notification-service` | Node.js / TS | Async booking notifications with Inbox deduplication | `notification_db` |

## Local Infrastructure

| Component | Purpose | Internal DNS | Default Host Port |
|---|---|---|---|
| PostgreSQL 16 | Hosts 8 isolated logical databases with separate credentials | `postgres:5432` | `127.0.0.1:5433` |
| RabbitMQ 3.13 | Durable topic exchange `staywise.events`, retries, DLQs | `rabbitmq:5672` | `127.0.0.1:5672` / UI `15672` |
| Redis 7 | Ephemeral cache and rate-limit state for API Gateway | `redis:6379` | `127.0.0.1:6379` |
