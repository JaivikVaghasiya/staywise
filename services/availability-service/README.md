# Availability Service

Node.js + TypeScript service owning per-night room inventory, atomic multi-night holds, confirmations, releases, expiry, and inventory audit logs (`availability_db`).

- gRPC (`:50051`, requires `x-internal-token` metadata): `CheckAvailability`, `HoldRooms`, `ConfirmHold`, `ReleaseReservation`, `GetReservationStatus` — contract at [availability.proto](../../contracts/proto/availability/v1/availability.proto).
- Manager Express API (`:8083`, routed via Gateway): `PUT/GET /api/v1/hotels/{hotelId}/room-types/{roomTypeId}/inventory`.
- Outbox event: `availability.reservation.expired` (emitted by background hold-expiry worker).
- Migrations: `npm run migrate` (`migrations/001_init.sql`)
- Seed: `npm run seed` (96 nights from `2026-12-26` to `2027-04-01` for seeded room types)
