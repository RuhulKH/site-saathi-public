FROM python:3.15-slim AS base

COPY --from=ghcr.io/astral-sh/uv:0.12.8 /uv /uvx /bin/

ENV UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy \
    UV_PYTHON_DOWNLOADS=never \
    PYTHONUNBUFFERED=1

WORKDIR /app

# Tesseract reads the plan's area table when it is drawn as a picture (spec 0008); Debian ships its English data.
RUN apt-get update \
    && apt-get install -y --no-install-recommends tesseract-ocr \
    && rm -rf /var/lib/apt/lists/*

COPY pyproject.toml uv.lock ./
RUN --mount=type=cache,target=/root/.cache/uv uv sync --locked --no-dev

COPY app ./app

ENV PATH="/app/.venv/bin:$PATH"

# The pytest suite with its fixtures (root script `test:processor`, spec 0008). Never deployed.
FROM base AS test
RUN --mount=type=cache,target=/root/.cache/uv uv sync --locked
COPY tests ./tests
CMD ["pytest", "-q"]

# The service Compose runs (the last stage, so it stays the default target).
FROM base AS runtime

# Read only access to the files volume is all this service needs.
RUN useradd --system --uid 10001 processor
USER processor

EXPOSE 8000

CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
