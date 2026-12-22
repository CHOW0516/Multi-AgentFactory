#!/usr/bin/env bash
set -euo pipefail

if [[ -z "${DATABASE_URL:-}" ]]; then
  echo "ERROR: DATABASE_URL environment variable is not set." >&2
  exit 1
fi
if [[ "${DATABASE_URL}" == *"sslmode="* ]]; then
  echo "ERROR: asyncpg uses 'ssl=require' instead of 'sslmode=require' in DATABASE_URL." >&2
  exit 1
fi
if [[ -z "${RABBITMQ_URL:-}" ]]; then
  echo "ERROR: RABBITMQ_URL environment variable is not set." >&2
  exit 1
fi

echo "==> Running database migrations..."
alembic upgrade head

echo "==> Initializing the database if empty..."
python -m app.bootstrap

echo "==> Starting FastAPI + embedded agents on port ${PORT:-10000}..."
exec uvicorn app.main:app --host 0.0.0.0 --port "${PORT:-10000}"
