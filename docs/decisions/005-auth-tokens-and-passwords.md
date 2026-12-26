# ADR-005: JWT Signing and Password Hashing

- **Status:** Accepted
- **Date:** 2026-12-26

## Context

Phase 1 introduces user authentication across the API Gateway, Identity Service, and Hotel Catalog Service.

## Decision

- Passwords are hashed with `bcrypt` (`bcryptjs`, configurable cost default `10`). Pure JS avoids native compilation issues on Alpine images.
- Access tokens are short-lived (15 min) HS256 JWTs carrying `sub`, `email`, `role`, `iss`, `aud`, and `exp`.
- Both API Gateway and downstream services (e.g., Hotel Catalog) verify JWT signatures and claims independently so authorization never depends solely on the Gateway.
- Refresh tokens are 256-bit opaque random strings stored as SHA-256 hashes in `refresh_sessions` and rotated on every use. Reusing a revoked refresh token revokes all active sessions for that user.
- Self-registration accepts only `GUEST` or `HOTEL_MANAGER`; `ADMIN` cannot be self-assigned.

## Consequences

- Zero-dependency local setup across Node.js and Go.
- **Production upgrade:** Replace shared HS256 secret with asymmetric RS256/EdDSA signing and a JWKS endpoint so only Identity holds the signing key.
