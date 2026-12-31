# Multi-stage Dockerfile for NotiAfterClass
# Uses node:24-bookworm-slim so Node 24's built-in node:sqlite works natively
# and Playwright installs the exact Chromium revision matching package-lock.json.

FROM node:24-bookworm-slim AS builder

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY tsconfig.json tsconfig.server.json tsconfig.web.json ./
COPY shared ./shared
COPY server ./server
COPY web ./web

RUN npm run build

FROM node:24-bookworm-slim AS runner

ENV TZ=Asia/Ho_Chi_Minh \
    NODE_ENV=production \
    PORT=3000 \
    HOST=0.0.0.0 \
    DATA_DIR=/data \
    ZALO_PROFILE_DIR=/data/zalo-profile \
    WEB_DIST_DIR=/app/dist/web \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright

RUN apt-get update \
    && apt-get install -y --no-install-recommends tzdata ca-certificates \
    && ln -snf /usr/share/zoneinfo/${TZ} /etc/localtime \
    && echo "${TZ}" > /etc/timezone \
    && groupadd --gid 1001 app \
    && useradd --uid 1001 --gid app --create-home --shell /usr/sbin/nologin app \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev \
    && npx playwright install --with-deps chromium \
    && (if [ -d /ms-playwright ]; then chmod -R a+rX /ms-playwright; fi) \
    && rm -rf /var/lib/apt/lists/*

COPY --from=builder /app/dist ./dist

RUN mkdir -p /data/screenshots /data/zalo-profile \
    && chown -R app:app /app /data

USER app

VOLUME ["/data"]

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/api/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "dist/server/src/index.js"]
