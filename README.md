# AI Visual Reviewer

An AI QA engineer for pull requests. When a branch gets a preview deployment, it reads the diff, plans what to test, and drives a real browser through the preview while you watch live. You stay in control throughout: play, pause, step, approve, take over or give instructions. Feature by feature it briefs you on what changed, tests it, and collects your feedback. You then submit one review, which goes to the **GitHub PR**, the linked **ClickUp tasks** and a **Slack** channel. Approved scenarios can become **Playwright regression specs**, delivered as a PR.

```
push ─▶ GitHub App webhook ─▶ orchestrator ─▶ plan_run (diff → Claude planner) ─▶ plan approval (dashboard)
                                   │                                                       │
                                   ▼                                                       ▼
                     WebSocket hub ◀──── worker (Playwright + agent loop) ◀──── execute_run (guided)
                         │                                                                 │
                         ▼                                                                 ▼
                     dashboard  ── review & submit ──▶ GitHub comment/review · ClickUp comments · Slack thread
                                ── generate specs  ──▶ verified Playwright specs PR
```

| App / package | What it does |
| --- | --- |
| `apps/orchestrator` | Fastify API, GitHub webhooks, WebSocket hub, Slack/ClickUp/GitHub delivery, stale-run reaper |
| `apps/worker` | Playwright + Chromium, planner and executor agent loop (Claude), spec generation |
| `apps/dashboard` | SvelteKit UI: live view, plan editor, guided review, report, settings (English and Japanese) |
| `apps/demo-target` | Small notes app to test against (`?bug=1` turns on an intentional bug) |
| `packages/shared` | zod schemas: config, plan, WebSocket protocol, review renderers |
| `packages/db` | Drizzle schema and migrations, pg-boss queue, S3 storage, encrypted secrets |
| `packages/github` | Git provider access (GitHub App or token), check runs / commit statuses, comments, spec PRs |

Node 26 runs TypeScript directly, so the Node apps have no build step. Design choices are recorded in [docs/DECISIONS.md](docs/DECISIONS.md), and the security model in [docs/SECURITY.md](docs/SECURITY.md).

---

## Quick start (local, about 10 minutes)

Requirements: Node 26, pnpm 12 (`npm i -g pnpm@12`), Docker.

```bash
pnpm install
cp .env.example .env                      # works as-is for local dev
docker compose up -d                      # Postgres :5433, S3 (RustFS) :9300, bucket init
pnpm --filter @air/worker exec playwright install chromium

# four terminals (or your process manager of choice)
pnpm --filter @air/demo-target dev        # http://localhost:5174
pnpm --filter @air/orchestrator dev       # http://localhost:4100 (runs migrations on start)
pnpm --filter @air/dashboard dev          # http://localhost:5180
pnpm --filter @air/worker dev-run --url http://localhost:5174 \
  --plan fixtures/demo-plan.json --scripted fixtures/demo-script.json \
  --setup fixtures/demo-auth.setup.ts --secret TEST_USER_EMAIL=demo@example.com \
  --secret TEST_USER_PASSWORD=demo1234 --persist
```

Open the printed `http://localhost:5180/runs/<id>` link. With `DEV_LOGIN` set, you are signed in as a local reviewer. The `--scripted` flag replays a recorded LLM script, so this demo needs no API key. To use Claude, leave out `--scripted`, set `ANTHROPIC_API_KEY`, and drop `--plan` to let the planner work from a real diff.

The full stack with a queue worker (webhooks → plan → execute → specs):

```bash
pnpm --filter @air/worker start           # consumes plan_run, execute_run, generate_specs
```

### Checks

```bash
pnpm lint && pnpm typecheck && pnpm test   # unit + integration (real Chromium, scripted LLM, never the real API)
pnpm --filter @air/dashboard e2e           # dashboard E2E (starts demo-target, orchestrator, dashboard)
pnpm smoke                                 # opt-in: real Claude against demo-target (needs ANTHROPIC_API_KEY)
```

---

## Connect a real repository (about 20 minutes)

### 1. Create a GitHub App

In GitHub, go to **Settings → Developer settings → GitHub Apps → New GitHub App**.

| Setting | Value |
| --- | --- |
| Webhook URL | `https://<orchestrator-host>/webhooks/github` |
| Webhook secret | random string → `GITHUB_WEBHOOK_SECRET` |
| Repository permissions | Checks **RW**, Pull requests **RW**, Contents **RW** (only needed for spec PRs), Deployments **R**, Metadata **R** |
| Events | Push, Pull request, Deployment status, Check run, Installation, Installation repositories |

Then generate a private key and set `GITHUB_APP_ID` and `GITHUB_PRIVATE_KEY` (PEM; literal `\n` line breaks are fine). Install the App on a **sandbox repository** first.

### 2. Create a GitHub OAuth App (dashboard sign-in)

Set the callback URL to `https://<dashboard-host>/auth/callback/github`, then set `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET`. Access mirrors GitHub:

- **read** permission can watch runs;
- **write** permission can control runs, review and submit;
- **admin/maintain** permission can trust the repo and manage its secrets.

Remove `DEV_LOGIN`; it is ignored when `NODE_ENV=production` anyway.

### 3. Add `.ai-review.yml` to the target repository

```yaml
version: 1
app:
  description: "B2B invoicing app. Users create customers and send invoices."
  baseBranch: main
preview:
  source: github-deployments      # or: api (see below)
  environmentPattern: "Preview*"
auth:
  setupScript: e2e/ai-review.setup.ts   # optional; runs only if the repo is marked trusted
  secrets: [TEST_USER_EMAIL, TEST_USER_PASSWORD]
allowedOrigins: ["https://*.vercel.app"]
review:
  mode: guided                    # brief → test → feedback, feature by feature
report:
  github: { enabled: true, mode: comment }      # or: review
  clickup: { enabled: true, workspaceId: "9012345678" }
  slack: { enabled: true, channel: "C0123456789", threadPerFeature: true }
specs:
  outputDir: e2e/ai-generated
```

The full reference is in [IMPLEMENTATION_PLAN.md §3.1](docs/IMPLEMENTATION_PLAN.md).

### 4. Secrets, trust and integrations

In the dashboard, open **Settings → your repo**:

- **Secrets:** set `TEST_USER_EMAIL` and the other secrets the config names. Values are encrypted at rest and write-only. The AI only ever sees their names.
- **Trust:** turn it on only if the repo's `auth.setupScript` or app build command should run inside workers.
- **Test connection:** checks the GitHub App installation, `SLACK_BOT_TOKEN` (needs `chat:write`, `channels:read` and `groups:read`, and the bot must be invited to the channel) and `CLICKUP_API_TOKEN`. Both tokens live **only** on the orchestrator.

### Mobile and desktop apps

Besides web apps, a run can drive a native app: Android (emulator), iOS (simulator) or macOS. Set it in
**Settings → your repo → What to test**, or in `.ai-review.yml`:

```yaml
target:
  platform: android            # web | android | ios | macos
  build: flutter build apk --debug   # runs in the checkout (trusted repositories only)
  app: build/app/outputs/flutter-apk/app-debug.apk
  appId: com.example.app       # optional: read from the app when omitted
  device: emulator-5554        # emulator serial / AVD, simulator name or UDID
  reversePorts: [80]           # Android: lets the emulator reach backends on this machine
  resetBetweenScenarios: false # true clears app data before each scenario
```

The worker needs the platform tools: the Android SDK (`adb`, `emulator`) and a JDK for Android, Xcode for
iOS and macOS. Appium and its drivers come with the repository (`pnpm install`, then
`APPIUM_HOME=apps/worker/.appium npx appium driver install uiautomator2|xcuitest|mac2`). macOS apps need
the Accessibility permission for the Appium host process (System Settings → Privacy & Security).
Set `ALLOW_APP_TARGETS=false` to turn app runs off. Spec generation is available for web runs only.

### 5. No GitHub Deployments? Trigger runs from CI

Mint a token for the repo:

```bash
pnpm --filter @air/orchestrator create-token acme/shop "GitHub Actions"
```

Then add this workflow to the target repository:

```yaml
# .github/workflows/ai-review.yml (in the target repo)
on: { push: { branches-ignore: [main] } }
jobs:
  trigger:
    runs-on: ubuntu-latest
    steps:
      - name: Wait for preview & trigger AI review
        run: |
          PREVIEW_URL="https://${GITHUB_REF_NAME//\//-}.preview.example.com"   # adapt to your platform
          curl -fsS -X POST "$AI_REVIEW_URL/api/runs" \
            -H "Authorization: Bearer $AI_REVIEW_TOKEN" -H "Content-Type: application/json" \
            -d "{\"owner\":\"${GITHUB_REPOSITORY_OWNER}\",\"repo\":\"${GITHUB_REPOSITORY#*/}\",\"branch\":\"${GITHUB_REF_NAME}\",\"sha\":\"${GITHUB_SHA}\",\"previewUrl\":\"${PREVIEW_URL}\"}"
        env:
          AI_REVIEW_URL: ${{ vars.AI_REVIEW_URL }}
          AI_REVIEW_TOKEN: ${{ secrets.AI_REVIEW_TOKEN }}
```

---

## Self-serve mode (anyone can test their projects)

The dashboard is multi-tenant. Nobody has to touch the server to start testing:

1. **Sign in** with GitHub (or Google when `GOOGLE_CLIENT_ID/SECRET` are set). Every user gets a personal
   workspace, and can create team workspaces and invite people with single-use links. Roles are
   viewer < member < admin < owner.
2. **Connect an AI provider** in *Workspace → Connections*:
   - Claude, OpenAI, Gemini, or OpenRouter (one-click sign-in, gives access to every model family).
   - Keys are verified, encrypted with AES-256-GCM and never shown again; only the last 4 characters are
     displayed.
   - A repository can override the workspace's provider.
   - **Or use your own subscription** (self-hosted, `ALLOW_LOCAL_CLI_PROVIDERS`): sign in once on the
     server machine with `claude auth login` (Claude Code) or `codex login` (Codex CLI), then click
     *Link my account*. Runs then use your plan instead of an API key. You can re-check, change the
     models, re-link or unlink at any time. Usage counts against the plan's own limits; the per-run USD
     cap does not apply.
3. **Connect GitHub:** sign in with GitHub, install the GitHub App on the repo, or paste a fine-grained
   token (Contents: read, Pull requests: read and write, Commit statuses: read and write, Deployments:
   read). With a token the PR shows a commit status instead of a check run. On a self-hosted instance
   you can instead link the **GitHub CLI** (`gh auth login`); its token is read when needed and never
   stored.
4. **Add a repository** in *Workspace → Repositories*. You need push access, which is verified with your
   GitHub sign-in or the workspace token.
5. **Start a run** with *New run*:
   1. Pick a PR or a branch.
   2. Confirm the preview URL, which is detected from GitHub Deployments or preview statuses, or pasted.
   3. Approve the plan and watch it test.

   *Any PR by number* also accepts closed or merged PRs. Turn **Report to GitHub** off (the default for
   closed PRs) to test without posting a status, check or comment on the PR.

   Runs are listed with filters and keyset pagination.
6. **Optionally connect Slack and ClickUp** for review delivery, by token or by OAuth when the operator has
   set `SLACK_CLIENT_ID/SECRET` or `CLICKUP_CLIENT_ID/SECRET`.

The home page shows a getting-started checklist until these steps are done.

### Running a public instance

- Keep `PLATFORM_FALLBACK_CREDENTIALS=false` so users bring their own keys and don't spend yours.
- Leave `ALLOW_PRIVATE_PREVIEW_URLS`, `ALLOW_SETUP_SCRIPTS` and `ALLOW_LOCAL_CLI_PROVIDERS` unset in
  production, which means refused. Linking a personal Claude/ChatGPT subscription for other people's runs
  would share your account.
  Also block worker egress to private ranges at the network level.
- Tune `MAX_ACTIVE_RUNS_PER_WORKSPACE` and `MAX_RUNS_PER_DAY_PER_WORKSPACE`.
- Never set `DEV_LOGIN`.
- Read [docs/SECURITY.md](docs/SECURITY.md#phase-9-multi-tenant-production) before going live.

---

## Deploy

`docker-compose.prod.yml` is a single-host example:

- non-root users, read-only root filesystems and dropped capabilities;
- the worker on the official Playwright image with `init` and a 1 GB `/dev/shm`;
- two worker replicas.

```bash
cp .env.example .env.prod      # orchestrator + dashboard settings (see table below)
cp .env.example .env.worker    # worker settings: no SLACK/CLICKUP tokens, no OAuth secrets
docker compose -f docker-compose.prod.yml --env-file .env.prod up -d --build
```

Put a TLS reverse proxy in front of `:4100` (orchestrator, including WebSockets) and `:5180` (dashboard).

| Variable | Used by | Notes |
| --- | --- | --- |
| `DATABASE_URL` | orchestrator, worker | Postgres 16 |
| `S3_ENDPOINT`, `S3_PUBLIC_ENDPOINT`, `S3_BUCKET`, `S3_ACCESS_KEY`, `S3_SECRET_KEY`, `S3_REGION` | orchestrator, worker | any S3; the public endpoint is what browsers use for presigned URLs |
| `JWT_SECRET`, `INTERNAL_API_SECRET`, `WORKER_SHARED_SECRET` | all | `openssl rand -hex 32` each |
| `SECRETS_ENCRYPTION_KEY` | orchestrator, worker | 64 hex chars; encrypts repo secrets (AES-256-GCM) |
| `AUTH_SECRET`, `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | dashboard | sign-in |
| `GITHUB_APP_ID`, `GITHUB_PRIVATE_KEY`, `GITHUB_WEBHOOK_SECRET` | orchestrator, worker | GitHub App |
| `ANTHROPIC_API_KEY`, `PLANNER_MODEL`, `EXECUTOR_MODEL` | worker | platform key for legacy repos (and fallback); workspace repos use their own AI connection |
| `SLACK_BOT_TOKEN`, `CLICKUP_API_TOKEN` | **orchestrator only** | review delivery |
| `ORCHESTRATOR_URL`, `DASHBOARD_URL`, `PUBLIC_ORCHESTRATOR_WS_URL` | all | public URLs (`wss://` in production) |
| `PRODUCTION_URL_DENYLIST` | orchestrator | e.g. `https://app.acme.io,*.acme.io`: runs against these are refused |
| `ARTIFACT_RETENTION_DAYS` | orchestrator | S3 lifecycle rule for `runs/` (default 30) |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | dashboard | optional Google sign-in |
| `SLACK_CLIENT_ID/SECRET`, `CLICKUP_CLIENT_ID/SECRET` | orchestrator | optional one-click connections (redirect `…/oauth/<provider>/callback`) |
| `PLATFORM_FALLBACK_CREDENTIALS` | orchestrator, worker | lend server tokens to workspaces without connections (default off) |
| `MAX_ACTIVE_RUNS_PER_WORKSPACE`, `MAX_RUNS_PER_DAY_PER_WORKSPACE` | orchestrator | quotas (defaults 3 / 50, 0 = unlimited) |
| `ALLOW_PRIVATE_PREVIEW_URLS` | orchestrator, worker | SSRF guard off; unset = allowed outside production only |
| `ALLOW_SETUP_SCRIPTS` | worker | run trusted repos' `auth.setupScript`; unset = allowed outside production only |

Probes: `GET /healthz` (liveness) and `GET /readyz` (Postgres) on the orchestrator (`:4100`) and the worker (`:4200`).

CI ([.github/workflows/ci.yml](.github/workflows/ci.yml)) runs lint, typecheck, unit and integration tests against Postgres and S3 services, the dashboard E2E, and Docker image builds. It never calls the real LLM.
