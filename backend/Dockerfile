FROM python:3.12-slim
WORKDIR /app
# OPENBLAS: numpy (loaded by OR-Tools) otherwise reserves about 350 MB for threads the app never uses.
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 OPENBLAS_NUM_THREADS=1
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY . .
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
