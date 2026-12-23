# syntax=docker/dockerfile:1.7
# Demo target app (the "system under test" for CI and local demos).
FROM node:26-bookworm-slim AS build
WORKDIR /app
RUN npm install -g pnpm@12.30.1
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY packages/tsconfig/ packages/tsconfig/
COPY apps/demo-target/ apps/demo-target/
RUN pnpm install --frozen-lockfile --filter @air/demo-target...
RUN pnpm --filter @air/demo-target build

FROM node:26-bookworm-slim
ENV NODE_ENV=production PORT=5174 HOST=0.0.0.0
WORKDIR /app
COPY --from=build --chown=node:node /app/apps/demo-target/build ./build
COPY --from=build --chown=node:node /app/apps/demo-target/package.json ./package.json
USER node
EXPOSE 5174
CMD ["node", "build"]
