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
# Render also sits behind Cloudflare, whose public addresses must be skipped too, or people who reach the same
# Cloudflare server would still share one login limit. Ranges: https://www.cloudflare.com/ips/
PRIVATE_PROXIES="127.0.0.1,10.0.0.0/8,172.16.0.0/12,192.168.0.0/16"
CLOUDFLARE_IPV4="173.245.48.0/20,103.21.244.0/22,103.22.200.0/22,103.31.4.0/22,141.101.64.0/18,108.162.192.0/18,190.93.240.0/20,188.114.96.0/20,197.234.240.0/22,198.41.128.0/17,162.158.0.0/15,104.16.0.0/13,104.24.0.0/14,172.64.0.0/13,131.0.72.0/22"
CLOUDFLARE_IPV6="2400:cb00::/32,2606:4700::/32,2803:f800::/32,2405:b500::/32,2405:8100::/32,2a06:98c0::/29,2c0f:f248::/32"
exec uvicorn app.main:app --host 0.0.0.0 --port "${PORT:-10000}" \
  --forwarded-allow-ips "${FORWARDED_ALLOW_IPS:-$PRIVATE_PROXIES,$CLOUDFLARE_IPV4,$CLOUDFLARE_IPV6}"
