# Multi-stage production Dockerfile for TrackTrail backend API & BullMQ workers
FROM node:26-slim AS deps

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

FROM node:26-slim AS builder

WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npm run prisma:generate

FROM node:26-slim AS runtime-base

WORKDIR /app
ENV NODE_ENV=production
ENV PORT=5000

COPY --from=deps --chown=node:node /app/node_modules ./node_modules
COPY --from=builder --chown=node:node /app/generated ./generated
COPY --chown=node:node package.json package-lock.json prisma.config.ts tsconfig.prisma.json server.js worker.js batchWorker.js ./
COPY --chown=node:node adapters ./adapters
COPY --chown=node:node config ./config
COPY --chown=node:node lib ./lib
COPY --chown=node:node middleware ./middleware
COPY --chown=node:node prisma ./prisma
COPY --chown=node:node public ./public
COPY --chown=node:node queue ./queue
COPY --chown=node:node routes ./routes
COPY --chown=node:node scripts ./scripts
COPY --chown=node:node services ./services
COPY --chown=node:node utils ./utils
COPY --chown=node:node workers ./workers
RUN mkdir -p /app/screenshots && chown node:node /app /app/screenshots

USER node

FROM runtime-base AS api

EXPOSE 5000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 5000) + '/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"
CMD ["node", "server.js"]

FROM runtime-base AS worker

HEALTHCHECK NONE
CMD ["node", "worker.js"]
