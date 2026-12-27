CREATE TABLE IF NOT EXISTS rate_plans (
  hotel_id UUID NOT NULL,
  room_type_id UUID NOT NULL,
  currency CHAR(3) NOT NULL DEFAULT 'INR',
  base_nightly_minor BIGINT NOT NULL CHECK (base_nightly_minor >= 0),
  tax_bps INT NOT NULL DEFAULT 1200 CHECK (tax_bps BETWEEN 0 AND 10000),
  service_fee_minor BIGINT NOT NULL DEFAULT 0 CHECK (service_fee_minor >= 0),
  discount_bps INT NOT NULL DEFAULT 0 CHECK (discount_bps BETWEEN 0 AND 10000),
  cancellation_free_hours INT NOT NULL DEFAULT 24 CHECK (cancellation_free_hours >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (hotel_id, room_type_id)
);

CREATE TABLE IF NOT EXISTS seasonal_rates (
  id UUID PRIMARY KEY,
  hotel_id UUID NOT NULL,
  room_type_id UUID NOT NULL,
  start_date DATE NOT NULL,
  end_date DATE NOT NULL,
  nightly_minor BIGINT NOT NULL CHECK (nightly_minor >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (end_date > start_date),
  FOREIGN KEY (hotel_id, room_type_id) REFERENCES rate_plans(hotel_id, room_type_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS quotes (
  id UUID PRIMARY KEY,
  hotel_id UUID NOT NULL,
  room_type_id UUID NOT NULL,
  check_in DATE NOT NULL,
  check_out DATE NOT NULL,
  rooms INT NOT NULL CHECK (rooms > 0),
  currency CHAR(3) NOT NULL,
  nightly_breakdown JSONB NOT NULL,
  subtotal_minor BIGINT NOT NULL,
  discount_minor BIGINT NOT NULL,
  tax_minor BIGINT NOT NULL,
  fee_minor BIGINT NOT NULL,
  total_minor BIGINT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (check_out > check_in)
);

CREATE INDEX IF NOT EXISTS idx_seasonal_rates_lookup
  ON seasonal_rates(hotel_id, room_type_id, start_date, end_date);
