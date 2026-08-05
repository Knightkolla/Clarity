#!/usr/bin/env bash
# Reproducible test path: brings up a throwaway Postgres, migrates + seeds it, runs the full
# suite against it, then tears it down — win or lose. No local Postgres, no .env file, and no
# manual setup required; this is the one command CI or a fresh clone should run.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."

COMPOSE_FILE="docker-compose.test.yml"

cleanup() {
  docker compose -f "$COMPOSE_FILE" down -v
}
trap cleanup EXIT

docker compose -f "$COMPOSE_FILE" up -d --wait

export PORT="3999"
export DATABASE_URL="postgres://test:test@localhost:5433/test"
export MCP_ACCESS_TOKEN="isolated-test-token"
export MCP_TOKEN_SECRET="isolated-test-secret"
export POLICY_MAX_ORDER_VALUE_PAISE="500000"

npx tsx src/infra/migrate.ts
npx tsx src/infra/seed.ts
npx vitest run
