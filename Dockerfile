# Payrio: API server + built web app in one image.
FROM node:22-slim AS build
WORKDIR /app
RUN corepack enable
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY packages/core/package.json packages/core/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm --filter @payrio/web build

FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production PORT=3000 PAYRIO_DB=/app/data/payrio.db
COPY --from=build /app /app
VOLUME /app/data
EXPOSE 3000
WORKDIR /app/apps/server
CMD ["node_modules/.bin/tsx", "src/main.ts"]
