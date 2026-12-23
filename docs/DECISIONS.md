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
- **Ports.** Postgres 5433, S3 9100 (console 9101), orchestrator 4100, worker health 4200, dashboard 5180,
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
