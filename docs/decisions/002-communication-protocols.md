# ADR-002: Communication Protocols (REST, gRPC, RabbitMQ)

- **Status:** Accepted
- **Date:** 2026-12-26

## Context

The platform combines public APIs, low-latency Go↔Node.js internal calls, and asynchronous fan-out workflows.

## Decision

- **REST/HTTP:** Used at the public edge (`/api/v1`), Gateway-to-service routing, and Booking → Catalog snapshot reads.
- **gRPC + Protocol Buffers:** Used for strongly typed, low-latency internal calls (`Availability`, `Pricing`, `Payment`), including batched lookups from Search and Saga steps from Booking.
- **RabbitMQ (`staywise.events` topic exchange):** Used for async domain events that fan out or must not block checkout (catalog → search projection, booking → notification, expiry/payment events).
- All internal calls use Docker DNS (`staywise-net`) rather than looping through the API Gateway.
- No REST polling for durable events and no RabbitMQ RPC emulation for synchronous reads.

## Consequences

- Uses gRPC + Protocol Buffers across internal Node.js services (updated by ADR-006).
- Requires maintaining `.proto` contracts in `contracts/proto` and versioned JSON event schemas in `contracts/events`.
- Timeout reconciliation (status RPCs) is mandatory for mutating remote calls.
