# PrintPrep for a Hugging Face Space (or any Docker host).
# Runs in "hosted" mode: everyone needs PRINTPREP_PASSWORD, books come only
# from uploads, and old uploads/exports are deleted automatically.

# ---- web UI (only needed while building) ----
FROM node:24-slim AS web
WORKDIR /web
COPY web/package.json web/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY web/ ./
RUN npm run build

# ---- app ----
FROM python:3.12-slim
COPY --from=ghcr.io/astral-sh/uv:0.13.9 /uv /usr/local/bin/uv

# Hugging Face runs containers as user 1000
RUN useradd -m -u 1000 user
USER user
ENV HOME=/home/user \
    PATH=/home/user/app/.venv/bin:$PATH \
    UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy \
    PYTHONUNBUFFERED=1
WORKDIR /home/user/app

COPY --chown=user pyproject.toml uv.lock .python-version ./
RUN uv sync --frozen --no-dev --no-install-project
COPY --chown=user printprep ./printprep
COPY --chown=user README.md ./
RUN uv sync --frozen --no-dev
COPY --from=web --chown=user /web/dist ./web/dist

EXPOSE 7860
CMD ["printprep", "serve", "--hosted", "--port", "7860"]
