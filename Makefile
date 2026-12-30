.DEFAULT_GOAL := help

COMPOSE := docker compose
PATH_PREFIX := $(HOME)/.nvm/versions/node/v24.15.0/bin

.PHONY: help up up-infra migrate seed down logs ps verify-infra check-contracts typecheck reset

help:
	@echo "Targets:"
	@echo "  up-infra         Start postgres, rabbitmq, redis, jaeger, prometheus, grafana"
	@echo "  up               Start infra and build/start all 9 services (sequential)"
	@echo "  migrate          Run database migrations for all 8 DB-backed services"
	@echo "  seed             Seed deterministic users, hotels, inventory, and pricing"
	@echo "  verify-infra     Verify DB isolation, RabbitMQ exchange, and Redis"
	@echo "  check-contracts  Validate event JSON schemas, .proto files, OpenAPI, and ports"
	@echo "  typecheck        Run TypeScript typecheck across all 9 services"
	@echo "  down             Stop containers"
	@echo "  logs             Tail container logs"
	@echo "  ps               Show container status"
	@echo "  reset            Stop containers and wipe named volumes"

up-infra:
	$(COMPOSE) up -d --wait postgres rabbitmq redis
	$(COMPOSE) up --no-deps --exit-code-from rabbitmq-init rabbitmq-init
	$(COMPOSE) up -d jaeger prometheus grafana

up: up-infra
	COMPOSE_PARALLEL_LIMIT=1 $(COMPOSE) up -d --build --wait identity-service hotel-catalog-service search-service availability-service pricing-service payment-service booking-service notification-service api-gateway

migrate:
	$(COMPOSE) exec -T identity-service npm run migrate
	$(COMPOSE) exec -T hotel-catalog-service npm run migrate
	$(COMPOSE) exec -T search-service npm run migrate
	$(COMPOSE) exec -T availability-service npm run migrate
	$(COMPOSE) exec -T pricing-service npm run migrate
	$(COMPOSE) exec -T payment-service npm run migrate
	$(COMPOSE) exec -T booking-service npm run migrate
	$(COMPOSE) exec -T notification-service npm run migrate

seed:
	$(COMPOSE) exec -T identity-service npm run seed
	$(COMPOSE) exec -T hotel-catalog-service npm run seed
	$(COMPOSE) exec -T availability-service npm run seed
	$(COMPOSE) exec -T pricing-service npm run seed

down:
	$(COMPOSE) down

logs:
	$(COMPOSE) logs -f

ps:
	$(COMPOSE) ps

verify-infra:
	./scripts/verify-infra.sh

check-contracts:
	export PATH="$(PATH_PREFIX):$$PATH"; node ./scripts/check-contracts.mjs

typecheck:
	export PATH="$(PATH_PREFIX):$$PATH"; \
	(cd apps/api-gateway && npm run typecheck) && \
	(cd services/identity-service && npm run typecheck) && \
	(cd services/hotel-catalog-service && npm run typecheck) && \
	(cd services/search-service && npm run typecheck) && \
	(cd services/availability-service && npm run typecheck) && \
	(cd services/pricing-service && npm run typecheck) && \
	(cd services/payment-service && npm run typecheck) && \
	(cd services/booking-service && npm run typecheck) && \
	(cd services/notification-service && npm run typecheck)

reset:
	$(COMPOSE) down -v
