# ADR-009: Batched gRPC Fan-Out, Circuit Breaker & Search Degradation

- **Status:** Accepted
- **Date:** 2026-12-27

## Context

Search results must display live availability and indicative totals without issuing N+1 sequential RPCs per hotel or letting a slow/down downstream service take down the search endpoint.

## Decision

- Query the local `search_db` projection first to obtain candidate `(hotelId, roomTypeId)` pairs.
- Invoke `Availability.CheckAvailability` and `Pricing.GetQuotesForSearch` in **parallel, once per request (batched)** using `@grpc/grpc-js` with an explicit deadline (`2000ms` default).
- Protect both synchronous dependencies with independent 3-state circuit breakers (`CLOSED` → `OPEN` → `HALF_OPEN`, threshold `3` consecutive failures, reset timeout `15s`).
- Degrade gracefully instead of failing the entire search response:
  - Availability failure/open breaker sets `availabilityStatus: "degraded"` and `available: null` (never falsely reporting rooms available).
  - Pricing failure/open breaker sets `pricingStatus: "degraded"` and `indicativePrice: null`.
- Responses always include an explicit notice that final price and availability are revalidated during checkout.

## Consequences

- Prevents sequential RPC latency amplification and cascading timeouts.
- Circuit breakers fail fast during sustained outages so request threads and sockets are not exhausted.
