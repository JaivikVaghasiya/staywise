# Local Development Runbook

## Start / Stop Infrastructure

```bash
cp .env.example .env   # optional; defaults match .env.example
make up                # starts postgres, rabbitmq, redis and waits for health
make ps                # confirm all services are healthy
make verify-infra      # checks DB isolation, RabbitMQ exchange, and Redis
make logs              # follow container logs
make down              # stop containers (keeps volumes)
```

## Reset Local State

```bash
make reset             # stops containers and removes named volumes
make up                # re-initializes fresh databases and exchange
```

Note: `infrastructure/postgres/init/01-init-databases.sh` only runs when the `postgres_data` volume is empty. After changing that script, run `make reset && make up`.

## Inspect Infrastructure

- **PostgreSQL:** `docker compose exec postgres psql -U staywise_admin -d postgres -c '\l'`
- **RabbitMQ UI:** `http://127.0.0.1:15672` (default user `staywise_mq` / `change_me_mq`)
- **Redis:** `docker compose exec redis redis-cli -a change_me_redis ping`
