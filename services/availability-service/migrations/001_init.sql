CREATE TABLE IF NOT EXISTS nightly_inventory (
  hotel_id UUID NOT NULL,
  room_type_id UUID NOT NULL,
  stay_date DATE NOT NULL,
  total_quantity INT NOT NULL CHECK (total_quantity >= 0),
  reserved_quantity INT NOT NULL DEFAULT 0 CHECK (reserved_quantity >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (hotel_id, room_type_id, stay_date),
  CONSTRAINT chk_no_overbook CHECK (reserved_quantity <= total_quantity)
);

CREATE TABLE IF NOT EXISTS reservations (
  id UUID PRIMARY KEY,
  operation_id TEXT NOT NULL UNIQUE,
  booking_id TEXT NOT NULL,
  hotel_id UUID NOT NULL,
  room_type_id UUID NOT NULL,
  check_in DATE NOT NULL,
  check_out DATE NOT NULL,
  quantity INT NOT NULL CHECK (quantity > 0),
  status TEXT NOT NULL CHECK (status IN ('HELD', 'CONFIRMED', 'RELEASED', 'EXPIRED')),
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (check_out > check_in)
);

CREATE TABLE IF NOT EXISTS reservation_nights (
  reservation_id UUID NOT NULL REFERENCES reservations(id) ON DELETE CASCADE,
  hotel_id UUID NOT NULL,
  room_type_id UUID NOT NULL,
  stay_date DATE NOT NULL,
  quantity INT NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (reservation_id, hotel_id, room_type_id, stay_date)
);

CREATE TABLE IF NOT EXISTS idempotency_operations (
  operation_id TEXT PRIMARY KEY,
  operation_type TEXT NOT NULL,
  reservation_id UUID NULL,
  response_json JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS inventory_audit_log (
  id UUID PRIMARY KEY,
  hotel_id UUID NOT NULL,
  room_type_id UUID NOT NULL,
  stay_date DATE NOT NULL,
  total_quantity INT NOT NULL,
  actor_id TEXT NOT NULL,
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

CREATE INDEX IF NOT EXISTS idx_reservations_held_expiry
  ON reservations(expires_at)
  WHERE status = 'HELD';

CREATE INDEX IF NOT EXISTS idx_availability_outbox_pending
  ON outbox_events(next_attempt_at, created_at)
  WHERE published_at IS NULL;
