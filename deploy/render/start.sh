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
# Behind the host's proxy every request seems to come from one private address. Read the real one from
# X-Forwarded-For, or 20 wrong passwords by one person would lock everybody out of the login.
exec uvicorn app.main:app --host 0.0.0.0 --port "${PORT:-10000}" \
  --forwarded-allow-ips "${FORWARDED_ALLOW_IPS:-127.0.0.1,10.0.0.0/8,172.16.0.0/12,192.168.0.0/16}"
