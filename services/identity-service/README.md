# Identity Service

Node.js + TypeScript + Express.js service owning user accounts, credentials, roles (`GUEST`, `HOTEL_MANAGER`, `ADMIN`), and refresh sessions (`identity_db`).

- Public API: `POST /api/v1/auth/{register,login,refresh,logout}`, `GET /api/v1/users/me`
- Health: `GET /health/live`, `GET /health/ready`
- OpenAPI: [openapi.yaml](./openapi.yaml)
- Migrations: `npm run migrate` (`migrations/001_init.sql`)
- Seed: `npm run seed` (deterministic guest, manager1, manager2, admin)
