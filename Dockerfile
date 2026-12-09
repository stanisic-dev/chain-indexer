# syntax=docker/dockerfile:1.7
# One image for the indexer, the API and the scenario seeder; a second target serves the built dashboard.

FROM node:22-bookworm-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/core/package.json packages/core/
COPY packages/indexer/package.json packages/indexer/
COPY packages/api/package.json packages/api/
COPY packages/devnet/package.json packages/devnet/
COPY apps/dashboard/package.json apps/dashboard/
COPY contracts/package.json contracts/
RUN npm ci --no-audit --no-fund

# Contracts: OpenZeppelin comes from node_modules (contracts/lib/openzeppelin-contracts is a symlink to it).
FROM ghcr.io/foundry-rs/foundry:stable AS contracts
USER root
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY contracts ./contracts
RUN cd contracts && forge build --sizes >/dev/null

FROM node:22-bookworm-slim AS app
ENV NODE_ENV=production
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
COPY --from=contracts /app/contracts/out ./contracts/out
# /shared carries the scenario's indexer config to the indexer (a named volume inherits this ownership).
RUN mkdir -p /shared && chown node:node /shared
USER node
ENV PATH=/app/node_modules/.bin:$PATH
CMD ["tsx", "packages/indexer/src/bin/indexer.ts"]

FROM deps AS dashboard-build
ARG VITE_DEFAULT_SOURCE=live
ARG VITE_API_URL=http://localhost:8787
COPY . .
RUN npm run build -w @chain-indexer/dashboard

FROM nginx:1.29-alpine AS dashboard
COPY --from=dashboard-build /app/apps/dashboard/dist /usr/share/nginx/html
EXPOSE 80
