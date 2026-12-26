# ADR-006: Node.js + TypeScript + Express.js Across All Services

- **Status:** Accepted
- **Date:** 2026-12-26

## Context

The initial spec proposed a mixed Go + Node.js/Fastify stack. The developer requested standardizing all services on Node.js + TypeScript with Express.js and skipping automated test suites to stay focused on distributed-systems concepts.

## Decision

- Implement all 9 services in Node.js + TypeScript (strict mode).
- Use Express.js (`express` v5) for all HTTP services (`api-gateway`, `identity-service`, `hotel-catalog-service`, `search-service`, `booking-service`, and optional manager/internal HTTP endpoints).
- Keep the full distributed-systems architecture unchanged: REST (`/api/v1` vs `/internal/v1`), gRPC + Protocol Buffers (`Availability`, `Pricing`, `Payment`), RabbitMQ (`staywise.events`), database-per-service PostgreSQL, Redis, Outbox, Inbox, and Saga orchestration.
- Do not write automated test cases; verify each phase via TypeScript compilation, Docker Compose health checks, and manual `curl`/API verification commands.

## Consequences

- Single runtime and HTTP framework across the monorepo reduces context switching while keeping independent service boundaries, Dockerfiles, databases, and contracts intact.
- Trade-off: we drop the Go↔Node.js cross-language gRPC demo from `requirement.md`, though gRPC + `.proto` contracts remain unchanged and language-agnostic.
- Trade-off: without automated tests, regressions rely on strict typing, DB constraints, and manual verification drills.
