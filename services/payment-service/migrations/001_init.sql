CREATE TABLE IF NOT EXISTS payments (
  id UUID PRIMARY KEY,
  booking_id TEXT NOT NULL,
  mock_mode TEXT NOT NULL DEFAULT 'ok',
  amount_minor BIGINT NOT NULL CHECK (amount_minor >= 0),
  refunded_minor BIGINT NOT NULL DEFAULT 0 CHECK (refunded_minor >= 0 AND refunded_minor <= amount_minor),
  currency CHAR(3) NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('INITIATED', 'AUTHORIZED', 'CAPTURED', 'VOIDED', 'REFUNDED', 'FAILED')),
  auth_operation_id TEXT NOT NULL UNIQUE,
  provider_ref TEXT NOT NULL,
  failure_reason TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS payment_operations (
  operation_id TEXT PRIMARY KEY,
  operation_type TEXT NOT NULL,
  payment_id UUID NULL REFERENCES payments(id),
  response_json JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS outbox_events (
  id UUID PRIMARY KEY,
  event_type TEXT NOT NULL,
  event_version INT NOT NULL DEFAULT 1,
  routing_key TEXT NOT NULL,
  correlation_id TEXT NOT NULL,
  payload JSONB NOT NULL,
  attempts INT NOT NULL DEFAULT 0,
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_error TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  published_at TIMESTAMPTZ NULL
);

CREATE INDEX IF NOT EXISTS idx_payments_outbox_pending
  ON outbox_events(next_attempt_at, created_at)
  WHERE published_at IS NULL;
