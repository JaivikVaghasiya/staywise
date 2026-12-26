# ADR-004: Internal Service Auth and Public vs Internal Route Separation

- **Status:** Accepted
- **Date:** 2026-12-26

## Context

Internal endpoints (such as Booking → Catalog snapshot reads) and gRPC services must not be accidentally exposed to public clients or left unauthenticated.

## Decision

- Only the API Gateway (and local infra UIs bound to `127.0.0.1` in dev) binds host ports by default. Internal services communicate over the `staywise-net` Docker bridge network.
- Public REST routes live under `/api/v1/...`. Internal REST endpoints live under `/internal/v1/...` and are never proxied by the API Gateway.
- Internal service-to-service HTTP and gRPC calls authenticate using a shared internal service token (header `x-internal-token` / gRPC metadata `x-internal-token`) configured via environment variables in local dev.
- End-user authorization (roles and resource ownership) is enforced inside the owning service—not only at the API Gateway.

## Consequences

- Simple, explicit zero-dependency auth mechanism for local learning.
- **Production alternative:** Replace the shared static token with mTLS (e.g., SPIFFE/service mesh) or short-lived workload JWTs/OIDC tokens with per-service scopes.
