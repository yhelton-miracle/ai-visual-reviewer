# syntax=docker/dockerfile:1.7
# Dashboard: SvelteKit (adapter-node). Built in one stage, served by `node build` in the next.
FROM node:26-bookworm-slim AS build
WORKDIR /app
RUN npm install -g pnpm@12.30.1
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY packages/ packages/
COPY apps/dashboard/ apps/dashboard/
RUN pnpm install --frozen-lockfile --filter @air/dashboard...
RUN pnpm --filter @air/dashboard build

FROM node:26-bookworm-slim
ENV NODE_ENV=production PORT=5180 HOST=0.0.0.0
WORKDIR /app
# Runtime `dependencies` (incl. the workspace's @air/shared TypeScript) stay external to the bundle.
COPY --from=build --chown=node:node /app /app
USER node
EXPOSE 5180
WORKDIR /app/apps/dashboard
CMD ["node", "build"]
