# Production image: one server for the website and the API. Local development uses `make dev` instead.
FROM node:22-slim AS frontend
WORKDIR /frontend
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci
COPY frontend/ ./
RUN npm run build

FROM python:3.12-slim
RUN apt-get update && apt-get install -y --no-install-recommends stockfish && rm -rf /var/lib/apt/lists/*
WORKDIR /srv
COPY backend/requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt
COPY backend/app ./app
COPY --from=frontend /frontend/dist ./static
ENV PC_STATIC_DIR=/srv/static

# /srv stays read-only for this user, so without PC_DATABASE_URL the server fails to start
# instead of keeping data in a SQLite file that the next restart would lose.
RUN useradd --system plotline
USER plotline

EXPOSE 8000
# exec: uvicorn gets the stop signal directly and shuts down cleanly.
CMD ["sh", "-c", "exec uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8000}"]
