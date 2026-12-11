# Impulse app server and worker, for hosting (the provider is chosen after
# Phase 1). Node runs the TypeScript directly; the workspace is built here.
FROM node:26-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run web:build

FROM node:26-slim
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY --from=build /app/web/dist ./web/dist
COPY src ./src
COPY shared ./shared
COPY drizzle ./drizzle
COPY scripts/migrate.ts ./scripts/migrate.ts
EXPOSE 3100
# Run migrations, then the server (and, unless IMPULSE_WORKER=0, the worker in the same process).
# `exec` makes the server the container's main process: without it the shell stays in front, the host's
# request to stop (SIGTERM) goes to the shell and never reaches the server, and the server is killed mid-work.
CMD ["sh", "-c", "node scripts/migrate.ts && exec node src/server.ts"]
