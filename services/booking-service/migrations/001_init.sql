CREATE TABLE IF NOT EXISTS bookings (
  id UUID PRIMARY KEY,
  user_id UUID NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  hotel_id UUID NOT NULL,
  room_type_id UUID NOT NULL,
  check_in DATE NOT NULL,
  check_out DATE NOT NULL,
  rooms INT NOT NULL CHECK (rooms > 0),
  adults INT NOT NULL CHECK (adults > 0),
  status TEXT NOT NULL CHECK (status IN (
    'PENDING', 'CONFIRMED', 'FAILED', 'REJECTED', 'EXPIRED', 'CANCELLATION_PENDING', 'CANCELLED'
  )),
  hotel_snapshot JSONB NULL,
  price_snapshot JSONB NULL,
  quote_id UUID NULL,
  reservation_id UUID NULL,
  payment_id UUID NULL,
  total_minor BIGINT NULL,
  currency CHAR(3) NULL,
  cancellation_free_hours INT NULL,
  refundable_minor BIGINT NULL,
  failure_code TEXT NULL,
  failure_reason TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (check_out > check_in)
);

CREATE TABLE IF NOT EXISTS saga_instances (
  booking_id UUID PRIMARY KEY REFERENCES bookings(id) ON DELETE CASCADE,
  saga_type TEXT NOT NULL CHECK (saga_type IN ('CHECKOUT', 'CANCELLATION')),
  current_step TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('IN_PROGRESS', 'COMPLETED', 'COMPENSATED', 'FAILED')),
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS saga_steps (
  id UUID PRIMARY KEY,
  booking_id UUID NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
  step_name TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('STARTED', 'SUCCEEDED', 'FAILED', 'COMPENSATED', 'AMBIGUOUS')),
  details JSONB NULL,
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

CREATE INDEX IF NOT EXISTS idx_bookings_user_id ON bookings(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_saga_instances_in_progress ON saga_instances(updated_at) WHERE status = 'IN_PROGRESS';
CREATE INDEX IF NOT EXISTS idx_bookings_outbox_pending ON outbox_events(next_attempt_at, created_at) WHERE published_at IS NULL;
