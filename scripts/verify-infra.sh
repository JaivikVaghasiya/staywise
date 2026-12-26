#!/usr/bin/env bash
set -euo pipefail

if [ -f .env ]; then
  set -a
  source .env
  set +a
fi

check_db() {
  local db="$1" user="$2" pass="$3" other_db="$4"
  docker compose exec -T -e PGPASSWORD="$pass" postgres \
    psql -U "$user" -d "$db" -Atqc "SELECT 1" >/dev/null
  if docker compose exec -T -e PGPASSWORD="$pass" postgres \
    psql -U "$user" -d "$other_db" -Atqc "SELECT 1" >/dev/null 2>&1; then
    echo "FAIL: $user was able to access $other_db" >&2
    exit 1
  fi
  echo "OK: $user -> $db (denied $other_db)"
}

check_db "${IDENTITY_DB_NAME:-identity_db}"         "${IDENTITY_DB_USER:-identity_user}"         "${IDENTITY_DB_PASSWORD:-change_me_identity}"         "${CATALOG_DB_NAME:-catalog_db}"
check_db "${CATALOG_DB_NAME:-catalog_db}"           "${CATALOG_DB_USER:-catalog_user}"           "${CATALOG_DB_PASSWORD:-change_me_catalog}"           "${IDENTITY_DB_NAME:-identity_db}"
check_db "${SEARCH_DB_NAME:-search_db}"             "${SEARCH_DB_USER:-search_user}"             "${SEARCH_DB_PASSWORD:-change_me_search}"             "${CATALOG_DB_NAME:-catalog_db}"
check_db "${AVAILABILITY_DB_NAME:-availability_db}" "${AVAILABILITY_DB_USER:-availability_user}" "${AVAILABILITY_DB_PASSWORD:-change_me_availability}" "${BOOKING_DB_NAME:-booking_db}"
check_db "${PRICING_DB_NAME:-pricing_db}"           "${PRICING_DB_USER:-pricing_user}"           "${PRICING_DB_PASSWORD:-change_me_pricing}"           "${PAYMENT_DB_NAME:-payment_db}"
check_db "${BOOKING_DB_NAME:-booking_db}"           "${BOOKING_DB_USER:-booking_user}"           "${BOOKING_DB_PASSWORD:-change_me_booking}"           "${PAYMENT_DB_NAME:-payment_db}"
check_db "${PAYMENT_DB_NAME:-payment_db}"           "${PAYMENT_DB_USER:-payment_user}"           "${PAYMENT_DB_PASSWORD:-change_me_payment}"           "${BOOKING_DB_NAME:-booking_db}"
check_db "${NOTIFICATION_DB_NAME:-notification_db}" "${NOTIFICATION_DB_USER:-notification_user}" "${NOTIFICATION_DB_PASSWORD:-change_me_notification}" "${BOOKING_DB_NAME:-booking_db}"

exchange="${RABBITMQ_EXCHANGE:-staywise.events}"
mq_user="${RABBITMQ_DEFAULT_USER:-staywise_mq}"
mq_pass="${RABBITMQ_DEFAULT_PASS:-change_me_mq}"

docker compose exec -T rabbitmq rabbitmqctl list_exchanges -p / name type durable \
  | grep -E "^${exchange}[[:space:]]+topic[[:space:]]+true$" >/dev/null
echo "OK: RabbitMQ durable topic exchange '${exchange}' exists"

curl -fsS -u "${mq_user}:${mq_pass}" "http://127.0.0.1:${RABBITMQ_MGMT_HOST_PORT:-15672}/api/overview" >/dev/null
echo "OK: RabbitMQ management API authenticated"

redis_pass="${REDIS_PASSWORD:-change_me_redis}"
docker compose exec -T -e REDISCLI_AUTH="$redis_pass" redis redis-cli ping | grep -q PONG
echo "OK: Redis responded PONG"
