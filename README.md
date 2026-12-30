# StayWise

Microservices learning project implementing a hotel booking platform in **Node.js + TypeScript + Express.js** using REST, gRPC, RabbitMQ, PostgreSQL, Redis, and Docker Compose.

- Requirements: [requirement.md](./requirement.md)
- Phased plan: [plan.md](./plan.md)
- Architecture: [docs/architecture/overview.md](./docs/architecture/overview.md) | [docs/architecture/communication-matrix.md](./docs/architecture/communication-matrix.md)
- Stack ADR: [ADR-006](./docs/decisions/006-nodejs-express-stack.md)

## Prerequisites

- Docker & Docker Compose v2+
- GNU Make
- Node.js 22+ / 24+ (via `nvm`)

## Quick Start

```bash
cp .env.example .env   # optional for local defaults
make up                # infra + api-gateway + identity + hotel-catalog
make migrate           # apply per-service SQL migrations
make seed              # seed deterministic users, hotels, and room types
make verify-infra
```

Stop services with `make down`. Wipe all local data volumes with `make reset`.

## Local Ports

All ports bind to `127.0.0.1` only. Internal services (`identity-service`, `hotel-catalog-service`) do not expose host ports.

| Service | Port |
|---|---|
| API Gateway | `8080` |
| Jaeger UI (traces) | `16686` |
| Prometheus (metrics) | `9090` |
| Grafana (dashboards, `admin`/`staywise`) | `3000` |
| PostgreSQL | `5433` (container `5432`) |
| RabbitMQ AMQP | `5672` |
| RabbitMQ Management UI | `15672` |
| Redis | `6379` |

## Seed Accounts (Dev Only)

Password: `StayWise123!` (`SEED_USER_PASSWORD` in `.env`).

- `guest@staywise.local` (`GUEST`)
- `manager1@staywise.local` (`HOTEL_MANAGER`, owns Goa published + Bengaluru draft)
- `manager2@staywise.local` (`HOTEL_MANAGER`, owns Jaipur published)
- `admin@staywise.local` (`ADMIN`)

## Repository Layout

```text
apps/api-gateway/        # Public Express.js edge gateway (Phase 1)
services/                # 8 independently deployable domain services
contracts/proto/         # gRPC .proto definitions (Phase 3+)
contracts/events/        # RabbitMQ event schemas (Phase 2+)
infrastructure/          # Postgres, RabbitMQ, Redis, observability configs
docs/architecture/       # System overview and communication matrix
docs/decisions/          # Architecture Decision Records (ADRs)
docs/runbooks/           # Operational and local-dev runbooks
scripts/                 # Verification and helper scripts
```
