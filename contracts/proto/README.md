# Protobuf Contracts

All gRPC service contracts live here and are the single source of truth for TypeScript code generation (and remain language-agnostic for any future runtime).

## Planned Layout (Starting Phase 3)

```text
contracts/proto/
├── availability/v1/availability.proto   # Phase 3
├── pricing/v1/pricing.proto             # Phase 4
└── payment/v1/payment.proto             # Phase 6
```

## Evolution Rules

- Never reuse removed field numbers; mark them `reserved`.
- Add new fields with new field numbers to preserve backward compatibility.
- Every mutating RPC includes an `operation_id` / idempotency key field.
- Codegen targets (`make proto-lint`, `make proto-gen`) will be wired using `buf` via Docker (so no local compiler install is required) or local `protoc` in Phase 3.
