# Payment Service

Node.js + TypeScript mock payment gRPC service (`:50053`, health HTTP `:8085`, `payment_db`). Never stores real card data.

- gRPC (requires `x-internal-token`): `AuthorizePayment`, `CapturePayment`, `VoidAuthorization`, `RefundPayment`, `GetPaymentStatus` — contract at [payment.proto](../../contracts/proto/payment/v1/payment.proto).
- Deterministic mock tokens:
  - `tok_ok` (default): authorizes and captures cleanly.
  - `tok_decline`: declines authorization (`FAILED_PRECONDITION`).
  - `tok_capture_fail`: authorizes, then fails capture definitively.
  - `tok_capture_timeout`: commits `CAPTURED` and sleeps past caller deadline (`4500ms`) so Booking demonstrates status reconciliation via `GetPaymentStatus`.
  - `tok_error`: transient `UNAVAILABLE` provider error on authorize.
- Outbox events: `payment.authorized`, `payment.captured`, `payment.failed`.
- Migrations: `npm run migrate` (`migrations/001_init.sql`)
