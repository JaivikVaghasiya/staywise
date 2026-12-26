CREATE TABLE IF NOT EXISTS hotels (
  id UUID PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  property_type TEXT NOT NULL CHECK (property_type IN ('HOTEL', 'RESORT', 'APARTMENT', 'HOSTEL', 'VILLA')),
  city TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT '',
  country TEXT NOT NULL,
  address_line TEXT NOT NULL,
  postal_code TEXT NOT NULL DEFAULT '',
  star_rating SMALLINT NOT NULL CHECK (star_rating BETWEEN 1 AND 5),
  amenities TEXT[] NOT NULL DEFAULT '{}',
  image_urls TEXT[] NOT NULL DEFAULT '{}',
  cancellation_free_hours INT NOT NULL DEFAULT 24 CHECK (cancellation_free_hours >= 0),
  status TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'PUBLISHED', 'ARCHIVED')),
  manager_id UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  published_at TIMESTAMPTZ NULL
);

CREATE TABLE IF NOT EXISTS room_types (
  id UUID PRIMARY KEY,
  hotel_id UUID NOT NULL REFERENCES hotels(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  max_adults INT NOT NULL CHECK (max_adults >= 1),
  max_children INT NOT NULL DEFAULT 0 CHECK (max_children >= 0),
  bed_type TEXT NOT NULL DEFAULT '',
  amenities TEXT[] NOT NULL DEFAULT '{}',
  image_urls TEXT[] NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'INACTIVE')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_hotels_manager_id ON hotels(manager_id);
CREATE INDEX IF NOT EXISTS idx_hotels_city_status ON hotels(lower(city), status);
CREATE INDEX IF NOT EXISTS idx_room_types_hotel_id ON room_types(hotel_id);
