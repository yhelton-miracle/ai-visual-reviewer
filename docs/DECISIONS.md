# Decisions log

Non-obvious choices made while implementing `IMPLEMENTATION_PLAN.md`, newest last.

## Phase 1

- **TypeScript 7 + tools that need the TS JS API.** TS 7 is the native compiler and has no classic JS API, which
  typescript-eslint, svelte-check and drizzle-kit need. The repo's `typescript` dependency is
  `npm:@typescript/typescript6` (Microsoft's official compat package). The TS 7 compiler is installed as
  `typescript7` and exposed as the `tsc7` bin by `@air/tsconfig`; every Node package's `typecheck` runs `tsc7`.
  SvelteKit apps typecheck with `svelte-check` (TS 6 API), which is what SvelteKit 3 supports.
- **No build step for Node packages.** Node 26 strips types natively, so `@air/shared`, `@air/db`, the
  orchestrator and the worker run `.ts` directly (`erasableSyntaxOnly`, `.ts` import extensions). Workspace
  packages export `./src/index.ts`; Vite (dashboard) consumes the same sources.
- **zod 4 built-in JSON Schema.** `zod-to-json-schema` does not support zod 4; tool input schemas use
  `z.toJSONSchema()` instead (same output purpose, one less dependency).
- **Nested config defaults use `.prefault({})`** (zod 4) so partially specified sections still get inner defaults.
- **Local S3 = RustFS, not MinIO.** MinIO stopped publishing public Docker images (pull is denied), so local dev
  uses `rustfs/rustfs` (MinIO-compatible, Apache-2.0) + `amazon/aws-cli` for bucket/CORS/lifecycle init.
  Code only uses the generic S3 API, so production can use any S3 provider.
- **Ports.** Postgres 5433, S3 9300 (console 9301; 9100 clashed with a local Dart/Flutter tool), orchestrator 4100, worker health 4200, dashboard 5180,
  demo-target 5174 — chosen to avoid common local conflicts (5432, 9000, 5173).
- **SvelteKit 3 conventions.** Config lives in `sveltekit({...})` inside `vite.config.ts` (no `svelte.config.js`),
  `#lib` subpath imports replace `$lib`, `class:` directives are deprecated (use `class={[…, {…}]}`).
- **Demo target state** is in-memory per browser session (cookie `sid`), so parallel runs never interfere. The
  intentional bug (`?bug=1`, sticky for the session) drops the note title on create/edit.
- **Extra tables/columns** beyond §4: `api_tokens` (hashed repo tokens for `POST /api/runs`),
  `webhook_deliveries` (dedupe), `repos.trusted`/`default_config`, `runs.meta` (PR text, changed files, route
  hints, warnings), `runs.heartbeat_at` (stale-run reaper), `actions.during_takeover`/`result`,
  `deliveries.external_data` (Slack ts per thread reply, ClickUp comment ids, GitHub review id).

## Phase 2 — browser runner, gate, agent loop

- **Planner output uses structured outputs, not a forced `submit_plan` tool.** Opus 5.5 / Sonnet 5.5 reject
  forced `tool_choice` (400). `planOutputSchema()` derives a structured-output-safe JSON Schema from the zod plan
  (all keys required, `additionalProperties: false`, no min/max/pattern); the result is still validated with zod.
- **No manual snapshot pruning.** These models keep thinking blocks tied to an append-only history, so editing old
  tool results would break it. The executor uses server-side context editing (`clear_tool_uses_20250919`, keeps the
  last 4 tool uses, never clears `check`/`finish_scenario`/`ask_human`) instead.
- **Server-side refusal fallbacks are on** (`server-side-fallback-2026-07-01`, `fallbacks: "default"`) for the
  real API. A remaining refusal ends the scenario as `blocked`. Turn off with `serverFeatures: false`.
- **Mutating tools return a fresh snapshot** (`ok\n\n<snapshot>`), which saves one round trip per step.
- **Session priming** visits the preview URL exactly as given once before the setup script, so query flags and
  cookies (e.g. the demo's `?bug=1`) apply to the whole run; the storageState is reused by every scenario.
- **`settle(page)`** waits for `load` and then a short network-idle window after each action and before a snapshot.
  Without it, typing into server-rendered inputs before hydration is lost (seen on the SvelteKit demo).
- **Takeover-pending actions are rejected** with a "call snapshot before acting" note instead of being replayed,
  because refs are invalid after a human touched the page.
- **Checks are recorded as actions** (with their result) so spec generation (Phase 7) can turn them into assertions.
- **A "pass" with failed checks becomes "fail"**, and the summary lists the failed checks (the agent's original
  summary is kept as an observation).
- **Executor tool schemas are not `strict`.** They are validated with zod on receipt; an invalid input goes back as
  an error tool_result.
- **Scripted LLM uses `$ref: "role:name"` placeholders** resolved against the latest snapshot, so scripts survive
  ref renumbering.

## Phase 3 — live hub and dashboard

- **Auth.js through `@auth/core`, not `@auth/sveltekit`.** `@auth/sveltekit` (peer: Kit 1/2) imports `$env/*`,
  which SvelteKit 3 removed. `apps/dashboard/src/lib/server/auth.ts` makes the same calls (`Auth()` for
  `/auth/*`, `getToken()` to read the session cookie) against `$app/env/private`. Providers: GitHub OAuth, plus a
  `dev` credentials provider only when `DEV_LOGIN` is set and `NODE_ENV !== 'production'`. The GitHub token stays
  in the encrypted session cookie and is never returned by `/auth/session` or a load function.
- **SvelteKit 3 explicit env** (`src/env.ts` with `defineEnvVars` + zod); `.env` is read from the repo root
  (`env.dir: '../..'`).
- **JWTs are HS256 built on `node:crypto`** (`@air/shared/jwt`, a separate entry so browser bundles never pull
  `node:crypto`). Viewer tokens: `JWT_SECRET`, 10 min, `{ sub, runId, role }`. Worker tokens: `WORKER_SHARED_SECRET`
  (shared by orchestrator and workers), 12 h, `{ runId }`.
- **Dashboard → orchestrator** uses `/internal/*` with `Bearer INTERNAL_API_SECRET`; the dashboard decides the
  role (GitHub repo permission: push/maintain/admin → reviewer, pull → viewer; dev login → reviewer) and asks the
  orchestrator for a viewer token at `POST /api/runs/:id/token`.
- **Hub keeps a live copy of the snapshot** by applying incremental messages, so late joiners see the right state
  immediately; it overrides `snapshot.viewers` (the hub knows the count). Commands are audit-logged by the hub
  (it knows the authenticated actor); takeover key presses are redacted to `•` before logging.
- **`worker.online` message** (hub → viewers) added to the protocol so the UI can show "worker offline".
- **Screencast runs only while someone watches** (viewer count from the hub); one CDP session per scenario page
  serves both the screencast and takeover input.
- **`dev-run` (dashboard mode) creates a `local/dev-run` repo + run row** directly in Postgres and keeps the
  in-memory recorder (the DB/S3 recorder comes in Phase 5).
- **Design.** Tailwind v4 tokens as CSS variables (light/dark), component classes as `@utility`, bits-ui for
  dialogs/tabs/slider/command, lucide icons, system font stack with Japanese fallbacks (no web-font download).
  Extras: "Miru" mascot whose face mirrors what the run needs, ⌘K command palette, keyboard shortcuts, focus
  mode, "save this frame", background-tab title flash + optional desktop notification when approval/answers
  are needed.
- **Locale:** Paraglide strategy `cookie → preferredLanguage → baseLocale` (en/ja); the switcher sets the cookie.

## Phase 4 — GitHub integration and diff-based planner

- **`@air/github` package** wraps `@octokit/app` (installation tokens, webhook verification) and the check-run
  helpers. Both the orchestrator (triggers) and the worker (status updates during planning and execution) use it.
  The status → check-run mapping lives in one place (`checkStateFor`).
- **Webhooks answer 202 before handling.** The JSON body is read raw (a parser scoped to the webhook route only)
  so the signature is checked against the exact bytes. Deliveries are deduped through `webhook_deliveries`, and
  handlers run after the reply so GitHub's 10 s timeout never applies.
- **push + pull_request for the same commit make one run.** The second event adds the PR number, base sha and
  PR text to the existing run instead of creating another one. A run is only created when no active run exists
  for that sha.
- **Invalid or missing `.ai-review.yml`** falls back to the repo default config, or the built-in defaults, and adds
  a warning. The warning shows on the check run and on the plan page.
- **`PRODUCTION_URL_DENYLIST`** is a list of comma-separated host or origin globs. A matching preview URL fails the run
  (webhook path), or `POST /api/runs` returns 422. Non-http(s) URLs are always refused.
- **`POST /api/runs`** authenticates with a per-repo token (`air_…`, stored only as a sha256 hash, created by
  `pnpm --filter @air/orchestrator create-token owner/repo`). The repo comes from the token; an `owner`/`repo` in
  the body must match it.
- **pg-boss queue options:** a guided review waits on a human, so `execute_run` expires after 24 h (the ceiling
  without transactional workers). `plan_run` expires after 30 min. Each worker process takes one job at a time
  (`batchSize 1`, `localConcurrency 1`), because a run owns a browser. Jobs use `singletonKey = runId`.
- **Checkout is a partial clone** (`--filter=blob:none`, so blobs arrive lazily). The installation token goes in an
  `http.extraHeader` and never in the URL or argv logs; git error output is scrubbed. The base is the merge-base
  with the PR base sha, or with `origin/<baseBranch>`.
- **Diff budget:** files are ranked UI > API > styles > other, tests last, deletions after edits. Lockfiles,
  build output, snapshots and binaries are skipped. `-U5` diffs are added up to 60k tokens (4 chars/token),
  with an 8k-token cap per file, and cut text is marked. Route hints cover SvelteKit, Next (app and pages
  routers), Nuxt, Astro and Remix. Test files are classified as "other" even when they sit under `routes/`.
- **Planner uses structured outputs** (`output_config.format` json_schema), not a forced `submit_plan` tool,
  because Claude Opus 5.5 rejects forced `tool_choice`. Zod still checks what JSON schema cannot express
  (cross-references, duplicate ids, empty features, `maxScenarios`). One append-only retry gets the
  validation errors. `effort: high`, adaptive thinking with a summarized display, and server-side refusal
  fallbacks (`fallbacks: "default"`) are on. A `refusal` stop reason fails planning with a clear message.
  `ScriptedLlmClient` gained `plannerTurns` to test the retry path.
- **Setup scripts run only for `repos.trusted`.** The path is resolved inside the checkout, and `../` escapes are
  refused.
- **DbRecorder** writes rows as the run goes and uploads images through a bounded queue (concurrency 4).
  Trace and video files are read into memory immediately, because the session deletes its artifact
  directory when it closes. The DB run status follows the controller (running ⇄ paused). A heartbeat is
  written every 15 s.
- **Plan editor (`/runs/[id]/plan`)**: an editor store with undo/redo (⌘Z / ⇧⌘Z, ⌘S saves) validates live
  with the shared `Plan` schema, so the browser and the orchestrator agree. Scenarios stay grouped in feature
  order, which is the order the guided review follows. Features and scenarios reorder by drag and drop
  (including moving a scenario to another feature) and can be merged. The **"Preview briefing"** dialog renders
  the same `BriefingCard` the guided live view will use.
  Extras:
  - a review-time estimate per feature and in total;
  - a change overview (composition bar, files, pages touched);
  - a **coverage check** that lists changed UI/API files no feature claims (`relatedFiles`).
- **Dashboard JSON mutations** check `Origin` against the dashboard's own origin. Since Auth.js cookies are
  SameSite=Lax and JSON requests need a CORS preflight that the dashboard never grants, this blocks
  cross-site writes without a separate CSRF token.
- **Acceptance limits:** the real GitHub App flow (sandbox app and repo) cannot run in CI. Webhooks, check runs
  and repo reads are tested against msw, and checkout and diff against real local git repos (`file://`).

## Phase 5 — Evidence, verdicts, reporting

- **S3 helpers moved to `@air/db`** (`Storage`, `UploadQueue`, `storageFromEnv`), because the orchestrator now
  presigns artifact URLs too.
- **Artifacts go through the report, not a public prefix.** `GET /internal/runs/:id/report` returns 1-hour
  presigned URLs for screenshots, traces and video. The dashboard serves it only after the repo permission
  check, and a key is presigned only when it sits under `runs/<runId>/`. The trace link uses
  `trace.playwright.dev/?trace=<presigned>` (bucket CORS allows that origin). Check-run images are not used
  yet: they would need long-lived public URLs. The PR comment links to the report instead.
- **Console/network errors are persisted** as `log.console` / `log.network` events tagged with the current
  scenario: console errors and warnings, plus requests that failed or returned ≥ 400. The cap is 500 per
  run, so a noisy page cannot flood the DB. Successful traffic stays in the live view only.
- **Check conclusion (§5.20)** is computed in `@air/shared` (`checkConclusion`) over the latest attempt of each
  scenario. `awaiting_review` now maps to `neutral` with the title "Awaiting human review" (it was
  `action_required` in Phase 4). Human verdicts can turn it into success or failure.
- **`publishRunSummary` (in `@air/github`)** rewrites the check-run output and the single PR comment
  (`<!-- ai-visual-review -->` marker, found by paginating the comments). It runs when the worker finishes and
  after every verdict change. GitHub errors are logged, never thrown. User text is escaped for markdown tables,
  and `@mentions` are neutralized with a zero-width space.
- **Run completion** is not triggered by scenario verdicts. It happens on **Submit review** (Phase 6, as the plan
  anticipates), so verdicts on the report page are optional detail.
- **Report UI extras:**
  - a confirmation progress ring;
  - a clickable verdict strip (one segment per scenario; faded until a human confirms);
  - filters for All / Problems / Needs your verdict;
  - an action filmstrip with a before/after lightbox (← →);
  - J/K to move, P/F to set a verdict;
  - notes saved on blur.
- **Local S3 port moved to 9300/9301.** A local Dart/Flutter tool was bound to 127.0.0.1:9100 and shadowed the
  container for `localhost`.
- **`pnpm --filter @air/worker seed-demo [--bug]`** runs the scripted demo through the real DB + S3 recorder and
  leaves an `awaiting_review` run, for UI work without a GitHub App or an API key.
- **pnpm build scripts:** `allowBuilds: { esbuild: false }`. esbuild ships prebuilt binaries, so its install
  script is not needed. pnpm 12 failed the install while the decision was pending.

## Phase 6 — Guided review and submission

- **The renderers live in `packages/shared/src/review/`**, not `src/report/` as the plan says, because
  `report.ts` already holds the Phase 5 report schemas. There is one `ReviewReport` model and three pure
  functions (`toGithubMarkdown`, `toSlackBlocks`, `toClickupMarkdown`), each snapshot-tested. Each destination
  has its own escaping:
  - **GitHub:** HTML entities, markdown punctuation, and `@` followed by a zero-width space.
  - **Slack:** `&<>` as entities, so `<!channel>`, `<@U…>` and links cannot be injected. Bare
    `@here`/`@channel`/`@everyone` and `*_~\`` are also defused.
  - **ClickUp:** plain text with mentions neutralized.
- **Feedback not tied to a feature** goes into a `general` section of the report, not into a fake feature.
- **The submission snapshot holds only accepted feedback.** Drafts block the submit (422 `draft_suggestions`).
  Dismissed items are dropped. A feature that never ran is always submitted as `not_tested`, whatever outcome
  was stored for it.
- **Screenshots in delivered messages** link to the dashboard route `/runs/:id/feedback/:fid/screenshot`. The
  route checks auth and repo access, then redirects to a 1-hour presigned URL. Raw presigned URLs never leave
  the dashboard. The dashboard's own thumbnails use the same route, so AI suggestions (stored as raw keys by
  the worker) and human feedback (presigned) render the same way.
- **Delivery granularity:** one `deliveries` row per destination, and per ClickUp **task**. The task's
  feature mapping is encoded in `targetRef` as `taskId|f1,f2`; an empty mapping means all features. A
  failure on one task therefore retries only that task. ClickUp with no task becomes a `skipped` row
  carrying the reason.
- **Resubmit edits in place.** At submit time, the `externalId`/`externalData` of the previous submission's
  *sent* delivery to the same target is copied forward. GitHub then updates the marker comment (or the commit
  comment). ClickUp `PUT`s the stored comment, falling back to a new comment if it was deleted (404). Slack
  `chat.update`s the parent and every reply, and posts replies only for features added since. Slack stores
  each `ts` as soon as it is posted, so a retry after a partial failure never duplicates messages.
- **GitHub review mode** posts a new review on every submission and dismisses the previous one. A review's
  body cannot be edited, and a `COMMENT` review cannot be dismissed, so that case is ignored silently. The
  check run is finalized with the submission's result: `failure` if any feature has changes requested,
  `success` if all tested features are accepted, `neutral` if nothing was tested. Once a submission exists,
  `publishRunSummary` steps aside so verdict edits cannot overwrite the submitted review.
- **Retries are layered.** `requestJson` retries 429 inline (honoring `Retry-After` up to 30 s) and 5xx with
  backoff, two times. A retryable failure then throws, so pg-boss retries the job (`retryLimit 5`,
  exponential backoff, `singletonKey` = delivery id). After 5 attempts, or on a non-retryable 4xx, the row is
  marked `failed` with the error, and the UI offers **Retry**. Deliveries run in the **orchestrator**: it is
  the only process holding `SLACK_BOT_TOKEN` and `CLICKUP_API_TOKEN`.
- **The Slack channel should be configured as an ID** (`C…`/`G…`). `conversations.info` needs one to verify
  the bot is a member. A `#name` still posts, but the panel shows a warning.
- **The orchestrator's run endpoint now returns `review` config.** The dashboard needs
  `pauseWhileCommenting`. Opening the comment drawer pauses the run only if it was playing, and closing it
  resumes only if it is still paused.
- **`dev-run --persist [--repo o/n] [--clickup-task ID]`** records to Postgres/S3 through `DbRecorder`, so the
  guided E2E covers feedback, the final review page and submission without a GitHub App.
- **UI extras:**
  - markup pen on the attached frame;
  - quick-start phrases per feedback kind;
  - a live checklist you can tick while watching (saved instantly);
  - the suggested verdict preselected from feedback and checklist;
  - a stepper that opens a read-only summary of each finished feature;
  - text-only previews of the Slack/GitHub/ClickUp messages (no `{@html}`);
  - a confetti + mascot celebration on the first submit;
  - `/settings/repos/[id]` with **Test connection** (Slack `auth.test` plus channel membership, ClickUp
    `GET /team`).

## Phase 7 — Regression specs from approved runs

- **Which scenarios become specs.** We take the latest attempt of each plan scenario. A scenario qualifies
  when a human marked it `pass`, or when the AI passed it inside a feature the reviewer **accepted**: guided
  review records approval per feature, not per scenario. An explicit `fail` always excludes it. The rule is
  `eligibleForSpecs` in `@air/shared`, used by both the orchestrator (count and 422) and the worker.
- **Codegen is deterministic and never calls the LLM.** Every line comes from a stored action:
  - the action's `locator` string is used only if it matches a `page.getBy…(`/`page.locator(` allowlist;
    anything else becomes a TODO, never code;
  - values are JSON-quoted;
  - `fill_secret` becomes `process.env.NAME!` (names are checked against `UPPER_SNAKE`);
  - only `check`s that passed are emitted;
  - rejected and failed actions are dropped;
  - a run of takeover actions becomes one `// TODO: human performed manual steps here`.
  The optional "LLM polish pass" from the plan is **not implemented**. Deterministic output is reviewable and
  stable, and a polish pass would need its own re-verify loop. It can be added later behind a flag.
- **Hydration waits.** SSR apps reset inputs that are filled before hydration. We saw this on the demo:
  `edit-note` failed while the run itself passed, because the agent settles after every action. Mutating
  actions now record `result: { urlBefore, urlAfter }`, and codegen emits
  `await page.waitForLoadState('networkidle')` after a `goto` or after any step that changed the URL during
  the run.
- **Verification uses Playwright Test, not our own runner.** The worker writes the specs into a scratch dir
  inside the worker package (`apps/worker/.specgen/`, gitignored), so `@playwright/test` resolves. It writes a
  JSON config (baseURL = preview, one worker, JSON reporter) and runs the CLI in a child process.
  - The preview is primed exactly like a run (`BrowserSession.start()`: visit the preview URL with its query
    flags, then the auth setup script). The resulting `storageState` is passed to the tests, which is how
    `?bug=1` and logins carry over.
  - The child gets a minimal env plus the repo's secrets, and nothing else from the worker env.
  - File names are prefixed with their plan order, because Playwright runs files alphabetically.
- **Delivery opens a PR containing only the verified spec files.** It uses the git data API:
  - a tree on top of the tested commit's tree, then a commit whose parent is the tested commit;
  - a branch `ai-review/specs-<sha7>`, force-moved on regeneration;
  - a PR into the tested branch, updated if one is already open.
  The repo's `playwright.config.*` is never touched. If none exists, the PR body carries a suggested config
  in a `<details>` block. Scenario titles are escaped with `escapeMd`. Without a GitHub App, the job still
  stores the specs and reports `prSkipped`.
- **Progress lives in `runs.meta.specs`** (`queued → generating → verifying → delivering → done|failed`), and
  the report panel polls it every 2 s while work is in progress. A second request returns 409 while a job is
  in flight, unless that job's state is older than 30 minutes (crashed worker). The job uses `retryLimit 0`:
  re-running Playwright automatically is rarely what you want, and the button stays available.
- **`DEV_SETUP_SCRIPT`** (worker, development only) supplies the auth setup script for `local/*` repos
  created by `dev-run --persist`. Those repos have no checkout to read `auth.setupScript` from. It is ignored
  when `NODE_ENV=production`.
- **UI:** a "Regression specs" card on the report shows a pipeline stepper, verified/PR chips, and one row per
  spec with step and TODO counts. Each row expands into a line-numbered, token-highlighted code view (plain
  text spans, no `{@html}`) with copy and download buttons and the verify output when a spec failed.

## Phase 8: Hardening, security, deployment

- **Secrets are redacted at the model boundary.** Masking password fields was not enough. A secret typed into a
  plain text field, or echoed by the app ("Signed in as demo@example.com"), would reach the model through a
  snapshot. `redactingClient` wraps the LLM client once in `executeRun` and replaces every secret value (4+
  chars, longest first) with `[secret:NAME]` in each request. It leaves base64 image bytes alone. Screenshots
  can still show text the app renders. They are sent only on `snapshot({screenshot:true})`, and fill_secret
  fields have no "after" shot.
- **Trust and secrets need GitHub admin/maintain, not write.** Trusting a repo lets its code run in workers
  next to its secrets, so it gets a higher bar than controlling a run. `repoAccess()` returns `{ role, admin }`
  from one cached permissions call. Secret values are write-only end to end: the PUT carries the value, and
  every response lists names only.
- **The permission cache is 60 s** (the plan says "cache 5 min"). It is a little more GitHub traffic, but a
  revoked user loses access within a minute.
- **Rate limiting** uses `@fastify/rate-limit`, global with an allow-list: `/internal/*` (server-to-server
  behind the shared secret), `/ws/*` (long-lived, JWT) and probes are exempt. Everything else, which is the
  public API and webhooks, gets 300/min per IP. The limit is high in tests (`rateLimitMax` overrides it).
- **Logs never contain tokens.** WebSocket URLs carry JWTs in `?token=`. A pino `req` serializer runs
  `redactUrl` on the URL, and authorization/cookie headers are redacted.
- **Stale-run reaper** runs every 30 s in the orchestrator. A `running`/`paused` run whose
  `coalesce(heartbeat_at, started_at, created_at)` is older than 2 minutes becomes `failed`, is never re-queued,
  gets its check run updated, and its viewers are told. `setRunStatus('running')` refreshes `heartbeat_at`, so
  a resumed run gets a fresh window. `dev-run` now sends heartbeats too.
- **A crashed `execute_run`** (an exception escaping `executeRun`) marks the run `failed` and syncs the check
  run before rethrowing. pg-boss never retries it (retryLimit 0).
- **Artifact retention** is applied by the orchestrator at startup (`PutBucketLifecycleConfiguration`, prefix
  `runs/`, `ARTIFACT_RETENTION_DAYS`). It is best-effort: if the provider refuses, a warning tells you to set
  the rule manually. The dev init script still installs the 30-day default.
- **Probes:** `/healthz` (process only) and `/readyz` (Postgres `select 1`) on both services. `/health` is
  kept for existing callers.
- **Dashboard client fix:** the orchestrator client sent `content-type: application/json` on body-less
  requests, and Fastify rejects an empty JSON body (`DELETE` returned 400). The header is now sent only with a
  body.
- **Docker images** install the workspace with `pnpm install --frozen-lockfile --prod --filter <app>...` and
  run TypeScript directly:
  - The **worker** uses `mcr.microsoft.com/playwright:v1.66.1-noble` (browsers and system libraries) with the
    Node 26 binary copied from `node:26-bookworm-slim`. The Playwright image ships an older Node, and we need
    native TS stripping. It runs as `pwuser`. `.specgen/` must be writable (a tmpfs under a read-only root FS),
    because generated specs resolve `@playwright/test` from the worker package.
  - The **dashboard** ships its installed workspace, because adapter-node keeps runtime `dependencies`
    (including the TypeScript `@air/shared`) external.
  - Verified locally: the orchestrator starts with `--read-only`, reports `/readyz` ok and applies retention;
    the worker image launches Chromium as uid 1001 on a read-only FS.
- **`docker-compose.prod.yml`** gives the worker its own env file, so integration tokens and OAuth secrets
  cannot leak into it by accident.
- **CI** reuses the dev `docker-compose.yml` for Postgres and S3. The dashboard E2E relies on
  `playwright.config.ts` `webServer` entries, and an image-build matrix keeps the Dockerfiles honest. No job
  has an `ANTHROPIC_API_KEY`.

## Phase 9 — Self-serve, multi-tenant production

### 9.1 Identity and workspaces
- **The orchestrator owns users.** The dashboard keeps stateless Auth.js JWT sessions. On sign-in it calls
  `POST /internal/users/upsert` (keyed by provider + provider account id, never by login or email) and stores
  the returned `uid` in the JWT. Sessions minted before Phase 9 have no `uid`, so it is resolved lazily (and
  cached for 10 minutes) from `token.sub`. Tenancy routes receive the acting user in an `x-user-id` header.
  That header is trusted only because `/internal` sits behind the shared internal secret.
- **Every user gets a personal workspace** on first sign-in, created in the same transaction. A personal
  workspace cannot be left or deleted on its own; it goes away with the account (9.6).
- **Roles:** `viewer < member < admin < owner`. A run's viewer role is derived from the workspace role:
  `member+` → `reviewer`, `viewer` → `viewer`.
  - Only owners grant or revoke ownership.
  - The last owner cannot be demoted or removed (409).
  - An admin cannot remove an owner.
- **Invites are links, not emails.** Sending email would need an SMTP provider and would leak addresses.
  - The token (`inv_` + 24 random bytes) is shown once; only its SHA-256 is stored.
  - Links are single-use (an atomic `update … where used_at is null and expires_at > now()`), expire after
    7 days, and cannot grant `owner`.
  - Accepting never downgrades an existing member.
- **Privacy:** member lists return login, name and avatar only. Emails are stored for the account owner (`/me`)
  and never shown to other members.
- **One repo belongs to one workspace:** the unique key is (provider, owner, name). The first claim wins, and
  claiming (9.3) requires proven admin/push access on the git host, so nobody can squat a repo they don't
  control. Other teams join through an invite. Repos with `workspace_id = null` are *legacy* (from a GitHub App
  installation before Phase 9). They keep the old rule: access follows the viewer's live GitHub permission.
  The runs list includes them only in the "All workspaces" scope.
- **Keyset pagination for runs** orders by `(created_at desc, id desc)` with an opaque base64url cursor. Offset
  paging drifts while runs are being created every few seconds, and the list polls every 4 s.
  - Scope, status group, repo, "started by me" and search are all server-side and URL-synced.
  - Filter changes replace the history entry, while paging pushes one, so "Back" walks pages.
  - The search escapes `%`, `_` and `\` before `ILIKE`.
  - When the URL names no scope, the list shows the current workspace if it has repositories, otherwise
    everything the user can see.
- **Audit log** (`audit_events`, bigserial) records workspace, member and invite changes now. Later slices add
  connection, repo and run events. Admins and owners can read it.
- **Google sign-in** is env-gated (`GOOGLE_CLIENT_ID`/`SECRET`). A Google identity is a separate user (no
  account linking yet) and carries no GitHub token, so it sees workspace repos only.
- **Svelte actions are deprecated** in this Svelte version, so `enhance` is wrapped as an attachment
  (`{@attach enhanced()}` in `#lib/ui/enhance.ts`).

### 9.2 Connections (bring your own credentials)
- **One connection per (workspace, kind, scope).** The scope is the whole workspace or one repo; a repo
  override beats the workspace default. Values use AES-256-GCM with `SECRETS_ENCRYPTION_KEY`, as repo
  secrets do. The dashboard only ever sees `meta.hint` (the last 4 characters), the account name and check
  results.
- **Verify before save.** `PUT …/connections` runs the provider check first and answers 422 with the
  provider's message when it fails, so a typo never replaces a working credential. Cheap shape checks
  (`xoxb-`, `sk-ant-`, `sk-or-`) run before any network call.
  - Checks: Anthropic `GET /v1/models`; OpenAI and Gemini (OpenAI-compatible endpoint) `GET /models`;
    OpenRouter `GET /key` plus the public model list; GitHub `GET /user`; Slack `auth.test`; ClickUp
    `GET /user`.
  - Model lists are stored in `meta.models` (non-chat models filtered out) and feed the planner/executor
    pickers.
- **AI provider choice:** exactly one workspace-wide AI connection is `meta.primary`. The first one saved
  becomes primary automatically. Runs use a repo-level AI override first, then the primary, then the newest.
  Only Anthropic has built-in default models. Other providers need a model picked from their live list, so
  the dashboard never ships hard-coded model names that go stale.
- **Integration clients are resolved per repo** (`makeIntegrationResolver`):
  - Workspace repos use their own Slack/ClickUp connections.
  - Legacy repos keep the server env tokens.
  - Workspace repos fall back to server tokens only with `PLATFORM_FALLBACK_CREDENTIALS=true`. Off by
    default: on a public instance it would spend the operator's tokens on strangers' projects.
  - The resolver runs in destinations, deliveries and the repo integration test, so the worker still never
    sees delivery tokens.
- **OAuth:** the dashboard owns the browser leg, the orchestrator owns the secrets.
  - `/oauth/:provider/start` (admins only) stores `{state, PKCE verifier, workspace, repo}` in an httpOnly,
    SameSite=Lax cookie scoped to `/oauth` for 10 minutes.
  - The callback checks `state` and forwards the code to `POST /internal/oauth/:provider/exchange`. That
    endpoint re-checks the admin role, exchanges the code with the client secret, and stores the token as a
    `method: 'oauth'` connection.
  - Providers:
    - Slack: v2 bot install with scopes `chat:write,channels:read,groups:read`.
    - ClickUp: standard code flow.
    - OpenRouter: PKCE with no client secret, so it is always available. It does not echo `state`, so the
      state rides on the callback URL.
  - Slack and ClickUp sign-in appear only when `SLACK_CLIENT_ID/SECRET` or `CLICKUP_CLIENT_ID/SECRET` are
    set. Pasting a token always works.
  - Anthropic, OpenAI and Gemini offer no third-party OAuth for API access, so they take API keys. "Sign in
    like AI extensions do" is covered by OpenRouter's OAuth, which gives access to all those model families.
- **Permissions:** viewers see connections (no secrets), members may run Test, and admins save, replace,
  pick models, star the primary or disconnect. Every change is audited (`connection.save/update/oauth/delete`)
  without values.
- `requestJson` now unwraps `{ error: { message } }` bodies (Anthropic/OpenAI/Gemini) instead of printing
  `[object Object]`.

### 9.3/9.4 Git provider abstraction, adding repositories, self-serve runs

- **`GitAccess`:** `packages/github/src/provider.ts` gives every caller one handle, `{octo, token(), via}`.
  - A repo with a GitHub App installation uses the App (`via: 'app'`).
  - Otherwise the workspace's GitHub connection (a fine-grained PAT) is used (`via: 'token'`).
  - `token` is lazy, so an installation token is minted only when the worker actually clones.
  - Bitbucket will be a second `GitAccess` implementation. Callers already avoid `GithubApp` directly.
- **Status reporting depends on the access type:**
  - Check runs need a GitHub App; a PAT gets a 403 when it tries to create one.
  - `reportStatus` creates or updates a check run with App access, and sets a commit status (context
    `ai-visual-reviewer`) with a token.
  - The PR shows a status either way. `neutral` maps to `pending` until the run completes, then to
    `success`.
  - `details_url` is only sent when absolute. An empty value keeps the current one, because GitHub rejects
    relative URLs.
- **Adding a repository requires push access, verified with a credential the user controls:**
  - The dashboard checks with the signed-in user's GitHub OAuth token when there is one. That token is never
    sent to the orchestrator or the client.
  - Otherwise the orchestrator checks with the workspace PAT.
  - "Admin of some workspace" is not enough. Anyone can create a workspace, so letting admins add any repo
    would let strangers attach and test other people's projects.
  - The first workspace to claim a repo owns it, and other workspaces get 409.
  - Legacy repos (no workspace, created by webhooks before phase 9) can be claimed after the same push check.
- **Preview URL detection, in order:**
  1. The newest successful GitHub Deployment for the head SHA (filtered by the repo's
     `preview.environment` pattern when set).
  2. A successful commit status whose context looks like a preview host (Vercel, Netlify, Cloudflare Pages,
     Render, …).
  3. The URL the user types in the wizard's check step. Detection only fills the field in; the user can
     always override it.
- **Manual runs are refused with machine-readable codes** so the wizard can say exactly what to fix:
  - `no_ai` (409): there is no AI connection and no platform fallback.
  - `no_preview` (422).
  - `unsafe_url` (422): reserved for the SSRF guard in 9.6, via the `checkPreviewUrl` hook.
  - `denied` (403): the user is not a member.
  - A manual run cancels older active runs for the same PR or branch, exactly like a webhook-triggered run.
  - It records `trigger: 'manual'` and `created_by`, opens the PR status, and audits `run.start`.
- **The wizard has 3 steps:**
  1. Repository.
  2. PR or branch. Open PRs show their last run, so you don't re-test the same head by accident.
  3. Check and start: a preflight shows the AI and preview status, then the run starts and lands on the plan
     approval page. Nothing executes before the plan is approved, as in phase 6.
  - `/runs/new?repo=&pr=` deep-links from the repo page's "Test this PR".

### 9.5 Multiple AI providers

- **One translating adapter, not a provider-neutral rewrite.**
  - The agent keeps building Anthropic-shaped requests. `OpenAiCompatClient` (behind the same `LlmClient`
    seam) translates them to `/chat/completions` and the answer back.
  - So the planner, executor, secret redaction, the scripted test client and every existing test are
    unchanged.
  - It serves OpenAI, Gemini (through Google's OpenAI-compatible endpoint) and OpenRouter. It uses plain
    `fetch`, with no extra SDKs and no OpenAI-compatibility layer in front of Claude: Claude still goes
    through the Anthropic SDK.
- **How requests translate:**
  - `tool_result` blocks become `tool` messages. Screenshots inside them move to a user message right
    after, because `tool` messages cannot carry images on most providers.
  - Thinking blocks, `cache_control`, betas, refusal fallbacks and context editing are dropped.
  - `output_config.format` becomes `response_format: json_schema` with `strict: false` (OpenAI's strict
    mode requires every property to be required).
  - Output tokens are clamped to `meta.maxOutputTokens`, default 8192, because Claude-sized requests (32k)
    are rejected by many models. OpenAI gets `max_completion_tokens`, the others `max_tokens`.
- **Context editing on the client side.** There is no server-side `clear_tool_uses` outside Anthropic. Above
  ~160k characters the adapter replaces tool results older than the newest 4 with a stub, and also old
  screenshots. `check`, `finish_scenario` and `ask_human` results are always kept.
- **Response mapping:**
  - `length` maps to `max_tokens`; `content_filter` or a `refusal` field maps to `refusal`.
  - Unparseable tool arguments become `{}`, so the tool's zod error goes back to the model.
  - Retries cover 408/409/429/5xx with `retry-after`.
- **Credentials and models per run** (`makeLlmResolver`):
  - Workspace repos use their AI connection (repo override, then primary, then newest).
  - The operator's `ANTHROPIC_API_KEY` is used only for legacy repos, or for workspace repos when
    `PLATFORM_FALLBACK_CREDENTIALS=true`, which the worker now reads too.
  - Non-Claude connections must have models picked. If only a planner model is picked, the executor
    reuses it.
  - The preflight refuses with `no_models` before a run is created, and the worker fails a run whose
    connection disappeared, with a clear message.
  - The run's meta records `aiProvider` and `plannerModel`.
- **Costs:** `MODEL_PRICES` only knows Claude. Other models are costed at the conservative fallback rate, so
  `limits.maxCostUsd` errs on the side of stopping early.
- **Codex:** OpenAI models offered only through the Responses API (some `codex` variants) will fail on
  `/chat/completions` with a provider error that is shown on the run. Pick a chat-capable model. A Responses
  adapter can be added behind the same seam if that becomes common.
- **The base URL is always the catalogue's, never user-configurable.** A user-set base URL would let a
  workspace make the worker POST to internal hosts (SSRF).

### 9.6 Safety for a public instance

- **The safety switches default by environment.** `ALLOW_PRIVATE_PREVIEW_URLS` and `ALLOW_SETUP_SCRIPTS`
  are on when unset outside production and off when unset in production (`allowedUnlessProduction`). Local
  dev and CI keep testing `localhost` previews, while a production deploy starts locked down. Operators on
  a private LAN opt in explicitly.
- **The SSRF guard has two layers:**
  1. Orchestrator: a manual run's preview URL must be http(s), must have no credentials, and every address
     it resolves to must be public. Loopback, RFC 1918, link-local and cloud metadata, CGNAT, ULA, NAT64,
     multicast and reserved ranges are refused, as are `localhost`, `*.internal` and `*.local`. Refusal:
     422 `unsafe_url`.
  2. Worker: `NetGuard` is a Playwright route on every context (priming, scenarios, the setup child). It
     aborts any request, not only navigations, whose host resolves to a private address. That covers
     in-page `fetch('http://169.254.169.254')` and redirects into the internal network.
  - The address checks are pure (`@air/shared/net.ts`) with an injected `lookup`, so the browser bundle
    never imports `node:dns`.
  - Known gap: Chromium does its own DNS resolution, so a DNS-rebinding host can still race the check.
    Production should also deny worker egress to private ranges at the network level. The guard is defence
    in depth, not the only control.
- **Setup scripts no longer run in the worker process.** Before, `import()` ran repository code next to
  `DATABASE_URL` and `SECRETS_ENCRYPTION_KEY`. Now:
  - A child process (`setup-runner.ts`) gets only `PATH/LANG/TZ/PLAYWRIGHT_BROWSERS_PATH`, a scratch
    `HOME`/cwd, secrets on stdin and a 120 s timeout. It returns the storageState as a file.
  - It still requires a trusted repo, and now also `ALLOW_SETUP_SCRIPTS`. A child process is not a sandbox:
    it can read the filesystem and reach the network. On a shared public instance, keep the switch off or
    run workers in throwaway containers.
  - Generated-spec verification already used a clean-env child.
- **Quotas per workspace:** `MAX_ACTIVE_RUNS_PER_WORKSPACE` (default 3) and
  `MAX_RUNS_PER_DAY_PER_WORKSPACE` (default 50); 0 means unlimited.
  - Manual starts get 429 `quota`.
  - Webhook triggers are skipped with a warning log, so pushes cannot queue unbounded work.
  - Legacy repos (no workspace) are not limited.
- **Account deletion:**
  - `GET /me/deletion` previews the effect, and `DELETE /me` asks for the typed login as confirmation.
  - Solo workspaces are deleted together with their repos, runs, connections and invites (FK cascades).
  - In shared workspaces the user leaves; an audit row `member.account_deleted` keeps the login.
  - The last owner of a shared workspace gets 409 until ownership is transferred.
  - The dashboard then clears the Auth.js session cookies and the cached user id. Otherwise the next request
    would silently re-create the account from the still-valid JWT.
  - Evidence objects in S3 for deleted runs are not removed synchronously: they expire through the bucket
    lifecycle rule on `runs/` (`ARTIFACT_RETENTION_DAYS`).

### 9.7 Onboarding

- **The getting-started checklist is derived from state, not stored.** It has 4 steps:
  1. AI connection, or platform fallback.
  2. GitHub: GitHub sign-in, the App on a repo, or a GitHub connection.
  3. A repository.
  4. A run.

  Each step is computed on the home page from the current workspace, so it can never disagree with
  reality. It disappears once everything is done.
- **Dismissal is per workspace and per browser**, through the `air_hide_start` cookie (1 year). There is no
  table or API for it, and dismissing one workspace does not hide the checklist in a new team workspace.
- **The E2E covers the new-user path without external calls.** It creates a workspace, follows the
  checklist, sees every provider card, gets a malformed key refused by the local shape check, reaches the
  repository panel and the wizard's empty state, dismisses the checklist and deletes the workspace.
  - Adding a real repository and starting a run needs GitHub and a model. That is covered at the API level
    (`repos.integration.test.ts`, msw-mocked GitHub) and by the scripted-LLM run E2E, not by calling real
    services.
  - The test caught a real bug: the dismiss button was covered by the header row.
- README gained a "Self-serve mode" walkthrough and a public-instance checklist. SECURITY gained a Phase 9
  table (rows 20–26), and `.env.example` documents every new variable.

### 9.8 Your own subscription through local CLIs

- **Claude Code and Codex are LLM adapters behind the same `LlmClient` seam** (`CliLlmClient`). Each call
  is stateless: the whole conversation is rendered as a transcript (with old tool results cleared, and
  only the screenshots since the last assistant turn attached), the tool catalogue goes into the system
  prompt, and the CLI must answer with one JSON object `{"text","tool_calls":[…]}` (or the structured-output
  schema). The planner and agent loop are unchanged.
- **Claude Code flags trim its own context** (`--tools "" --strict-mcp-config --setting-sources ""
  --disable-slash-commands --no-session-persistence`, a replaced system prompt): about 0.9k tokens of
  overhead instead of about 58k. **Never `--bare`**: it turns off OAuth, which is the whole point.
  Codex runs `exec --ephemeral --ignore-user-config -s read-only` with images via `-i`.
- **Every call runs in a fresh, empty temp directory with `cliEnv`**, which drops our secrets and any
  `ANTHROPIC_API_KEY`/`OPENAI_API_KEY`/`GH_TOKEN`-style overrides, so the CLI uses the signed-in account and
  can't read the repo or our environment.
- **Usage is reported as zero**: subscription calls have no per-token price, so the per-run USD cap does not
  apply. The plan's own limits do.
- **Gated by `ALLOW_LOCAL_CLI_PROVIDERS`** (allowed outside production). On a shared instance it would let
  every workspace spend the server owner's personal subscription. The orchestrator hides the cards, refuses
  linking (403), and the worker refuses to build the client when it is off.
- **Linking stores no secret**: the connection row has method `local` and a placeholder; linking and
  *Re-check* run `claude auth status`, `codex login status` or `gh api user`. The email and organization
  from `claude auth status` are not kept.
- **gh as a git credential**: lookup order is a GitHub token connection, then `gh_cli`. The token comes from
  `gh auth token` when needed, is cached in memory for 5 minutes and is never written to the database.
- **Quiet mode** (`meta.quiet`, *Report to GitHub* off) skips every GitHub write: commit status, check run,
  PR summary and the GitHub review delivery (marked skipped with a reason). The wizard turns it off by
  default for closed and merged PRs, and *Any PR by number* lets you test those, for example to replay
  past work against a local environment.

- **Found by the first real run (kiroql PR #5335 on a local environment, Claude Code subscription):**
  - SvelteKit 3's `redirect()` refuses other origins, so feedback screenshot links (presigned storage
    URLs) returned 500 and OAuth starts (Slack, ClickUp, OpenRouter) would have failed the same way. Both now
    use `externalRedirect()` (`lib/server/http.ts`), which only allows http(s).
  - The final review offered GitHub as a destination for quiet runs. Delivery already skipped it, but the
    page must not suggest otherwise: `resolveDestinations` now locks GitHub off with the reason.
  - `codex login status` prints to stderr, so `execCli` falls back to stderr when stdout is empty.
  - The workspace repository page now links to its settings page, where login secrets are set.
- **Found by the second real run (same PR, data prepared in the local database, two features, one re-run):**
  - The Claude CLI sometimes answers with its native `<invoke name=…><parameter …>` tool markup instead of
    the JSON reply contract. The agent then showed that markup as text and took no action. `CliLlmClient`
    now reads those blocks as tool calls, including blocks nested inside the JSON `text` field.
  - The CLI transcript attached images only after the last assistant turn, so the agent lost the page
    screenshot one step after a step that returned none. The newest screenshot is now always attached.
  - When a scenario passes on a re-run, the AI suggestions drafted from its earlier failing attempts are
    dismissed automatically (event `feedback.superseded`). They described a failure that no longer exists
    and blocked the final review until dismissed by hand. Suggestions the reviewer already accepted stay.
  - The wizard's "Report to GitHub" toggle is disabled until the preflight loads, so it no longer shows
    "on" for a moment before a closed PR turns it off.
  - Reviewer answers now carry over between scenarios. Each scenario still starts clean (fresh browser,
    own transcript), but the run keeps a short list of what the reviewer said: answers to `ask_human`
    (with the question), chat instructions and re-run instructions. Each new scenario's first message
    lists them, and the agent is told not to ask the same thing again unless the screen clearly differs.
    The list lives in the worker's memory for the run only (runs do not resume after a worker restart).
    It keeps the newest 20 notes, each clipped to 500 characters, so prompts stay small. Nothing new
    reaches the model: these texts were already sent in the scenario they were given in, and the secret
    redaction applies to them the same way.

### 10 Native app targets

- **Appium, not a custom driver per platform.** One WebDriver API covers the Android emulator
  (UiAutomator2), the iOS simulator (XCUITest) and macOS apps (Mac2, through the Accessibility API). The
  drivers are installed in the repository (`apps/worker/.appium`) so a worker needs no global setup beyond
  the platform SDKs (Android SDK, Xcode).
- **App runs reuse the web contract.** The agent sees the same kind of numbered snapshot and acts by ref,
  so the prompts, the approval gate, recording and the guided review are shared. Only the surface differs.
- **`app://<platform>/<appId>` as the preview URL.** Runs keep a required preview URL. App runs skip
  deployment detection, the URL denylist and the SSRF check, which only make sense for http(s).
- **Builds run only for trusted repositories,** with a minimal environment (no worker secrets) and a
  45-minute limit, for the same reason as setup scripts: the build command is repository code.
- **Videos are mp4** (the device's own screen recording) and apps have no Playwright trace.
- **Spec generation is web-only** for now: it writes Playwright tests.
- **Token scrubbing at the model boundary.** The first Android run showed why: the app opened Chrome with
  the user's access token in the URL, and the address bar reached the snapshot. Any `eyJ…` (JWT) string is
  now replaced with `[token]` when the app source is parsed and again before any request reaches the model.
  Repository secrets are still redacted by value as before.
- **Found by the first real app run (kiroql_app PR #277, Android emulator, Claude Code subscription):**
  - A portrait phone frame filled the panel width and was cut off; tall frames now fit the viewport height.
  - Text checks right after a tap that opens another app (a browser) failed before the screen was drawn.
    App text checks now wait up to 4 seconds for the text.
  - The agent could not swipe a carousel sideways. `scroll` now takes `left`/`right` and an optional `ref`.
  - The agent asked the reviewer to read full URLs in the browser. Planner and executor prompts now say to
    check what the opened screen shows instead of URL text.
  - Long unbroken strings (URLs) overflowed result cards; long words now wrap.
- **macOS apps (Mac2), found by the ai_tel_front PR #145 runs (Tauri, local mock backend):**
  - Mac2 sees the whole screen. Screenshots are cropped to the app window, and before every screenshot and
    action the app is brought to the front (`macos: queryAppState` / `activateApp`). If it cannot be, no
    screenshot is taken (fail closed): a covered window would otherwise show the editor or chat in front.
  - A freshly built app is registered with Launch Services and launched by path. By bundle id, macOS may
    start another copy of the same app (an older build) registered on the machine.
  - Element XPaths from the page source often do not resolve inside web content (WKWebView). Clicks,
    fills, value checks and scrolls fall back to the element with the same label near the same place, then
    to screen coordinates. Scrolls are sent at a screen point, in points (the old `amount / 40` barely moved).
  - One web element repeats its text in `label`, `title` and `value`, and a group repeats its text child.
    Text checks count each element once, and `element_count` counts the elements the snapshot lists.
  - A web `<select>` exposes the chosen option as its `title`; value checks read `value`, then `title`.
  - Automation Mode must not ask for authentication (`automationmodetool
    enable-automationmode-without-authentication`, run as the user, not with sudo). macOS reverted it once
    during testing; the run then fails at session start with "Timed out while enabling automation mode".
  - The Tauri CLI rejects `CI=1`; builds run with `CI=true`.
  - Appium ports are picked free per run (WebDriverAgent's default 9100 was taken on the test machine).
  - The agent cannot resize windows; layout checks at other widths are reported as not verified.
