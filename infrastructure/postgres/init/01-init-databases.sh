#!/bin/sh
set -eu

create_service_db() {
  db_name="$1"
  db_user="$2"
  db_pass="$3"

  psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname postgres <<-SQL
    SELECT format('CREATE ROLE %I LOGIN PASSWORD %L', '${db_user}', '${db_pass}')
    WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${db_user}')\gexec

    SELECT format('CREATE DATABASE %I OWNER %I', '${db_name}', '${db_user}')
    WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = '${db_name}')\gexec

    REVOKE ALL ON DATABASE "${db_name}" FROM PUBLIC;
    GRANT ALL PRIVILEGES ON DATABASE "${db_name}" TO "${db_user}";
SQL

  psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$db_name" <<-SQL
    REVOKE ALL ON SCHEMA public FROM PUBLIC;
    GRANT ALL ON SCHEMA public TO "${db_user}";
SQL
}

create_service_db "$IDENTITY_DB_NAME"     "$IDENTITY_DB_USER"     "$IDENTITY_DB_PASSWORD"
create_service_db "$CATALOG_DB_NAME"      "$CATALOG_DB_USER"      "$CATALOG_DB_PASSWORD"
create_service_db "$SEARCH_DB_NAME"       "$SEARCH_DB_USER"       "$SEARCH_DB_PASSWORD"
create_service_db "$AVAILABILITY_DB_NAME" "$AVAILABILITY_DB_USER" "$AVAILABILITY_DB_PASSWORD"
create_service_db "$PRICING_DB_NAME"      "$PRICING_DB_USER"      "$PRICING_DB_PASSWORD"
create_service_db "$BOOKING_DB_NAME"      "$BOOKING_DB_USER"      "$BOOKING_DB_PASSWORD"
create_service_db "$PAYMENT_DB_NAME"      "$PAYMENT_DB_USER"      "$PAYMENT_DB_PASSWORD"
create_service_db "$NOTIFICATION_DB_NAME" "$NOTIFICATION_DB_USER" "$NOTIFICATION_DB_PASSWORD"
