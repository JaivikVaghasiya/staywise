CREATE TABLE IF NOT EXISTS hotel_read_models (
  hotel_id UUID PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  property_type TEXT NOT NULL,
  city TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT '',
  country TEXT NOT NULL,
  address_line TEXT NOT NULL,
  postal_code TEXT NOT NULL DEFAULT '',
  star_rating SMALLINT NOT NULL,
  amenities TEXT[] NOT NULL DEFAULT '{}',
  image_urls TEXT[] NOT NULL DEFAULT '{}',
  cancellation_free_hours INT NOT NULL DEFAULT 24,
  status TEXT NOT NULL,
  published_at TIMESTAMPTZ NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- No FK to hotel_read_models so out-of-order room_type events are stored safely.
CREATE TABLE IF NOT EXISTS room_type_read_models (
  room_type_id UUID PRIMARY KEY,
  hotel_id UUID NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  max_adults INT NOT NULL,
  max_children INT NOT NULL DEFAULT 0,
  bed_type TEXT NOT NULL DEFAULT '',
  amenities TEXT[] NOT NULL DEFAULT '{}',
  image_urls TEXT[] NOT NULL DEFAULT '{}',
  status TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS inbox_events (
  event_id UUID PRIMARY KEY,
  event_type TEXT NOT NULL,
  processed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_search_hotels_city_status ON hotel_read_models(lower(city), status);
CREATE INDEX IF NOT EXISTS idx_search_rooms_hotel_status ON room_type_read_models(hotel_id, status);
