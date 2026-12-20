# --- Stage 1: Install production dependencies only ---
FROM node:20-alpine AS deps
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

# --- Stage 2: Non-root runtime (shared by Express gateway & BullMQ worker) ---
FROM node:20-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /app

RUN addgroup -S nexora && adduser -S -G nexora nexora \
  && mkdir -p /app/uploads \
  && chown -R nexora:nexora /app

COPY --from=deps --chown=nexora:nexora /app/node_modules ./node_modules
COPY --chown=nexora:nexora package.json ./
COPY --chown=nexora:nexora src ./src

USER nexora
EXPOSE 5000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD wget -qO- http://127.0.0.1:5000/api/health || exit 1

# Exec form ensures SIGTERM reaches Node.js directly for graceful shutdown.
CMD ["node", "src/server.js"]
