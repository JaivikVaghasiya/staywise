# API Gateway

Public Express.js edge gateway (`127.0.0.1:8080`). Handles routing, JWT verification, request/correlation ID propagation, upstream timeouts, payload limits, and Redis-backed rate limiting. Contains no business logic or checkout orchestration.

- Blocks `/internal/*` before routing (`404`).
- Forwards `Authorization` downstream so owning services re-verify JWT, roles, and ownership.
- Fails open with a warning log if Redis is transiently unreachable during rate limiting.
- Health: `GET /health/live`, `GET /health/ready`
