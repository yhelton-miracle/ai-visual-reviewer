# syntax=docker/dockerfile:1.7
# Orchestrator: Fastify API + WebSocket hub + webhook receiver + delivery jobs. Runs TypeScript natively (Node 26).
FROM node:26-bookworm-slim AS deps
WORKDIR /app
RUN npm install -g pnpm@12.30.1
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY packages/ packages/
COPY apps/orchestrator/ apps/orchestrator/
RUN pnpm install --frozen-lockfile --prod --filter @air/orchestrator...

FROM node:26-bookworm-slim
ENV NODE_ENV=production PORT=4100 HOST=0.0.0.0
WORKDIR /app
COPY --from=deps --chown=node:node /app /app
USER node
EXPOSE 4100
HEALTHCHECK --interval=15s --timeout=3s CMD node -e "fetch('http://127.0.0.1:4100/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
WORKDIR /app/apps/orchestrator
CMD ["node", "src/main.ts"]
