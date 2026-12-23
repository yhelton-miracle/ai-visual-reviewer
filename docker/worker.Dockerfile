# syntax=docker/dockerfile:1.7
# Worker: Playwright + Chromium + agent loop. Uses the official Playwright image (browsers and system
# libraries) with the Node 26 binary copied in, because the app runs TypeScript natively (DECISIONS.md).
FROM node:26-bookworm-slim AS node

FROM node:26-bookworm-slim AS deps
WORKDIR /app
RUN npm install -g pnpm@12.30.1
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY packages/ packages/
COPY apps/worker/ apps/worker/
RUN pnpm install --frozen-lockfile --prod --filter @air/worker...

FROM mcr.microsoft.com/playwright:v1.66.1-noble
COPY --from=node /usr/local/bin/node /usr/local/bin/node
ENV NODE_ENV=production HEADLESS=true WORKER_PORT=4200 PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
WORKDIR /app
COPY --from=deps --chown=pwuser:pwuser /app /app
# Writable scratch for spec verification; mount a tmpfs here when the root FS is read-only.
RUN mkdir -p /app/apps/worker/.specgen && chown pwuser:pwuser /app/apps/worker/.specgen
USER pwuser
EXPOSE 4200
HEALTHCHECK --interval=15s --timeout=3s CMD node -e "fetch('http://127.0.0.1:4200/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
WORKDIR /app/apps/worker
CMD ["node", "src/main.ts"]
