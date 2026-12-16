# Stage 1: build the desktop screens so the server can hand them to installed apps (/app/).
# Skipped (empty folder) when VITE_API_BASE_URL is not given; installed apps then keep their built-in screens.
FROM node:22-slim AS desktop-ui
WORKDIR /desktop
ARG VITE_API_BASE_URL=""
ARG VITE_WS_URL=""
ENV ELECTRON_SKIP_BINARY_DOWNLOAD=1 \
    VITE_USE_MOCKS=false
COPY desktop/package.json desktop/package-lock.json ./
RUN if [ -n "$VITE_API_BASE_URL" ]; then npm ci --no-audit --no-fund; fi
COPY desktop/ ./
RUN mkdir -p /desktop-ui && if [ -n "$VITE_API_BASE_URL" ]; then \
      api_url="${VITE_API_BASE_URL%/}"; \
      ws_url="${VITE_WS_URL:-$(echo "$api_url" | sed -e 's#^https://#wss://#' -e 's#^http://#ws://#')/ws}"; \
      VITE_API_BASE_URL="$api_url" VITE_WS_URL="$ws_url" npx vite build --outDir /desktop-ui; \
    fi

# Stage 2: the API server.
FROM python:3.12-slim

WORKDIR /app
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    EMBED_WORKERS=true \
    DOCUMENT_STORAGE_PATH=/tmp/documents \
    BACKUP_PATH=/tmp/backups

COPY backend/requirements.txt ./requirements.txt
RUN pip install --no-cache-dir -r requirements.txt

COPY backend/ /app/
COPY deploy/render/start.sh /start.sh
COPY --from=desktop-ui /desktop-ui /app/desktop-ui
RUN chmod +x /start.sh && mkdir -p /tmp/documents /tmp/backups

EXPOSE 10000

CMD ["/start.sh"]
