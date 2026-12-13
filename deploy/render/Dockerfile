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
RUN chmod +x /start.sh && mkdir -p /tmp/documents /tmp/backups

EXPOSE 10000

CMD ["/start.sh"]
