# StayWise

Microservices learning project implementing a hotel booking platform in **Node.js + TypeScript + Express.js** using REST, gRPC + Protocol Buffers, RabbitMQ, PostgreSQL (database-per-service), Redis, OpenTelemetry/Jaeger, Prometheus, Grafana, and Docker Compose.

## Docs

- Requirements: [requirement.md](./requirement.md)
- Phased plan: [plan.md](./plan.md)
- Architecture: [overview.md](./docs/architecture/overview.md) | [communication-matrix.md](./docs/architecture/communication-matrix.md) | [extensions.md](./docs/architecture/extensions.md)
- Decisions: [ADR Index (001–010)](./docs/decisions/README.md)
- Runbooks: [local-dev.md](./docs/runbooks/local-dev.md) | [rabbitmq-dlq.md](./docs/runbooks/rabbitmq-dlq.md) | [saga-recovery.md](./docs/runbooks/saga-recovery.md) | [failure-labs.md](./docs/runbooks/failure-labs.md)
- Contracts: [proto/](./contracts/proto/README.md) | [events/](./contracts/events/README.md)

## Quick Start (Clean Clone)

```bash
cp .env.example .env   # optional; defaults match .env.example
make up                # infra + observability + all 9 services
make migrate           # run migrations across all 8 DBs
make seed              # seed deterministic users, hotels, inventory, rates
make verify-infra      # verify DB isolation, RabbitMQ exchange, Redis
make check-contracts   # validate JSON schemas, .proto files, OpenAPI, ports
```

Reset everything cleanly with `make reset && make up && make migrate && make seed`.

## Services

| Service | Internal Ports | Database | Key Responsibility |
|---|---|---|---|
| `api-gateway` | `8080` (host `127.0.0.1:8080`) | Redis | Routing, JWT check, rate limit, `/internal/*` block |
| `identity-service` | `3001` | `identity_db` | Auth, roles, refresh-token rotation & reuse detection |
| `hotel-catalog-service` | `8081` | `catalog_db` | Hotels, room types, ownership, Outbox events |
| `search-service` | `8082` | `search_db` | Projection consumer, batched gRPC search, circuit breakers |
| `availability-service` | `8083` / gRPC `50051` | `availability_db` | Atomic `[checkIn, checkOut)` holds, expiry worker, manager API |
| `pricing-service` | `8084` / gRPC `50052` | `pricing_db` | Minor-unit quotes, seasonal overrides, cancellation refunds |
| `payment-service` | `8085` / gRPC `50053` | `payment_db` | Mock authorize/capture/void/refund/status + Outbox |
| `booking-service` | `8086` | `booking_db` | Checkout & cancellation Sagas, recovery worker, Outbox |
| `notification-service` | `8087` | `notification_db` | Inbox-deduped async consumer, tiered retries, DLQ |

## Local Ports (`127.0.0.1` only)

| Component | Port |
|---|---|
| API Gateway | `8080` |
| Jaeger UI (traces) | `16686` |
| Prometheus (metrics) | `9090` |
| Grafana (dashboards, `admin`/`staywise`) | `3000` |
| PostgreSQL | `5433` (container `5432`) |
| RabbitMQ AMQP / Management UI | `5672` / `15672` |
| Redis | `6379` |

## Seed Accounts (Dev Only)

Password: `StayWise123!` (`SEED_USER_PASSWORD` in `.env`).

- `guest@staywise.local` (`GUEST`)
- `manager1@staywise.local` (`HOTEL_MANAGER`, owns Goa published + Bengaluru draft)
- `manager2@staywise.local` (`HOTEL_MANAGER`, owns Jaipur published)
- `admin@staywise.local` (`ADMIN`)

## Failure Labs

```bash
./scripts/failure-labs.sh last-room        # 5 concurrent checkouts for 1 room (expect 1/4)
./scripts/failure-labs.sh capture-timeout  # ambiguous capture timeout reconciled via GetPaymentStatus
```
