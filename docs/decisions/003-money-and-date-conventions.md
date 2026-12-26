# ADR-003: Money Representation and Stay Date Intervals

- **Status:** Accepted
- **Date:** 2026-12-26

## Context

Floating-point rounding errors and ambiguous checkout-date handling cause subtle financial and overbooking bugs.

## Decision

- Store and transmit every monetary amount as an integer in minor units (e.g., paise or cents, `int64`) paired with an explicit ISO-4217 currency code (e.g., `INR`, `USD`). No floating-point types for money.
- Treat hotel stay dates as half-open calendar intervals `[checkIn, checkOut)` in `YYYY-MM-DD` format. A stay from `2027-01-10` to `2027-01-13` occupies and charges nights `2027-01-10`, `2027-01-11`, and `2027-01-12`.
- No multi-currency FX conversion in MVP; each quote uses one currency.
- Bookings persist an immutable snapshot of the agreed pricing breakdown so later rate changes never affect existing bookings.

## Consequences

- Arithmetic and rounding rules are deterministic across Go and Node.js.
- Inventory locking operates cleanly on exact per-night rows with zero off-by-one ambiguity.
