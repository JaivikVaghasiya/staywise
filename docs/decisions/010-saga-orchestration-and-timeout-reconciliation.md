# ADR-010: Checkout Saga Orchestration & Timeout Reconciliation

- **Status:** Accepted
- **Date:** 2026-12-27

## Context

Checkout spans four services (`Catalog`, `Pricing`, `Availability`, `Payment`) without distributed 2PC transactions. A remote timeout does not prove whether a side effect succeeded.

## Decision

- `booking-service` owns the checkout workflow as an **orchestrated Saga** (API Gateway never orchestrates checkout).
- Every remote side effect receives a deterministic, persisted operation ID (`holdOpId`, `authOpId`, `confirmOpId`, `captureOpId`, `releaseOpId`, `voidOpId`) stored in `saga_instances.payload`.
- Progress is written to `saga_instances` and `saga_steps` after every meaningful step.
- Compensations run in reverse order on definitive failure (`ReleaseReservation` on auth failure; inspect + release + `VoidAuthorization` on confirm/capture failure).
- On ambiguous `CapturePayment` failure (`DEADLINE_EXCEEDED` / `UNAVAILABLE`), Booking calls `Payment.GetPaymentStatus` before compensating:
  - `CAPTURED` → finalize booking as `CONFIRMED`.
  - `AUTHORIZED` → void authorization and release inventory.
  - Still unknown → leave `PENDING` for the Phase 8 recovery worker.
- Final `CONFIRMED` status and `booking.confirmed` outbox row commit in a single DB transaction; notifications happen asynchronously.

## Consequences

- Explicit, inspectable workflow state in PostgreSQL.
- Safe handling of duplicate `Idempotency-Key` requests and ambiguous payment timeouts.
- Trade-off: orchestrator couples to the RPC contracts of Catalog, Pricing, Availability, and Payment (mitigated via stable interfaces and versioned `.proto` files).
