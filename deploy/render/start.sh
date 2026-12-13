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

echo "==> Checking if initial seed is needed..."
if python - <<'PY'
import asyncio
from sqlalchemy import text
from app.core.db import get_engine

async def check():
    engine = get_engine()
    try:
        async with engine.connect() as conn:
            count = await conn.scalar(text("SELECT COUNT(*) FROM users"))
            return count or 0
    finally:
        await engine.dispose()

raise SystemExit(0 if asyncio.run(check()) == 0 else 1)
PY
then
  echo "==> Empty database detected; seeding initial demo data..."
  python -m app.simulator seed --scenarios
else
  echo "==> Database already seeded; skipping seed."
fi

echo "==> Starting FastAPI + embedded agents on port ${PORT:-10000}..."
exec uvicorn app.main:app --host 0.0.0.0 --port "${PORT:-10000}"
