# Payrio: API server + built web app in one image, running on Bun.
FROM oven/bun:1.4 AS build
WORKDIR /app
COPY package.json bun.lock ./
COPY packages/core/package.json packages/core/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
RUN bun install --frozen-lockfile
COPY . .
RUN bun run --filter @payrio/web build

FROM oven/bun:1.4-slim
WORKDIR /app
ENV NODE_ENV=production PORT=3000 PAYRIO_DB=/app/data/payrio.db
COPY --from=build /app /app
VOLUME /app/data
EXPOSE 3000
WORKDIR /app/apps/server
CMD ["bun", "src/main.ts"]
