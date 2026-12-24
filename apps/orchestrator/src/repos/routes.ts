// Phase 9.3/9.4: add repositories to a workspace, browse their pull requests, start runs by hand.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  audit,
  cancelOlderRuns,
  claimRepo,
  createRun,
  deleteRepo,
  findRepo,
  getRepo,
  listRuns,
  listWorkspaceRepos,
  requireRole,
  resolveCredential,
  TenancyError,
  updateRepo,
  upsertRepo,
  type Db,
  type RepoRow,
} from '@air/db';
import {
  branchHead,
  detectPreviewUrl,
  getPull,
  ghCliToken,
  getRepoInfo,
  listBranches,
  listOpenPulls,
  listUserRepos,
  openGitAccess,
  type GitAccessResolver,
  type GithubApp,
} from '@air/github';
import {
  AI_PROVIDERS,
  extractTaskIds,
  globMatch,
  previewUrlDenied,
  type AiProviderKind,
  type AiReviewConfig,
} from '@air/shared';
import { actor, guard } from '../tenancy/routes.ts';
import { loadConfig, openStatus, startWithPreview, type TriggerDeps } from '../github/triggers.ts';
import { toRunSummary } from '../summary.ts';

export interface RepoRouteDeps {
  db: Db;
  gh: GithubApp | null;
  gitAccess: GitAccessResolver;
  secretsKey: string | undefined;
  githubApiBase: string | undefined;
  platformFallback: boolean;
  triggers: TriggerDeps;
  /** Extra preview-URL check (Phase 9.6 SSRF guard); returns an error message or null. */
  checkPreviewUrl?: (url: string) => Promise<string | null>;
  /** Phase 9.8: CLI-account connections allowed (gh_cli as the workspace GitHub token, CLI AI providers). */
  allowLocalCli?: boolean;
}

const Ws = z.object({ workspaceId: z.uuid() });
const WsRepo = Ws.extend({ repoId: z.uuid() });
const Name = z.string().regex(/^[\w.-]{1,100}$/);

export function repoRoutes(internal: FastifyInstance, d: RepoRouteDeps) {
  const { db } = d;

  async function workspacePat(workspaceId: string): Promise<string | null> {
    if (!d.secretsKey) return null;
    const pat = await resolveCredential(db, d.secretsKey, { workspaceId, repoId: null, kind: 'github' });
    if (pat) return pat.secret;
    if (!d.allowLocalCli) return null;
    const local = await resolveCredential(db, d.secretsKey, { workspaceId, repoId: null, kind: 'gh_cli' });
    return local ? ghCliToken().catch(() => null) : null;
  }

  async function repoView(r: RepoRow) {
    const access = await d.gitAccess(r).catch(() => null);
    const [last] = await listRuns(db, { repoId: r.id, limit: 1 });
    return {
      id: r.id,
      provider: r.provider,
      owner: r.owner,
      name: r.name,
      fullName: `${r.owner}/${r.name}`,
      defaultBranch: r.defaultBranch,
      private: r.private,
      trusted: r.trusted,
      installed: !!r.installationId,
      access: access?.via ?? null,
      createdAt: r.createdAt.toISOString(),
      lastRun: last ? toRunSummary(last.run, last.repo) : null,
    };
  }

  async function workspaceRepo(workspaceId: string, repoId: string) {
    const r = await getRepo(db, repoId);
    if (!r || r.workspaceId !== workspaceId) throw new TenancyError(404, 'Repository not found');
    return r;
  }

  internal.get('/workspaces/:workspaceId/repos', async (req, reply) => {
    const u = await actor(db, req, reply);
    const p = Ws.safeParse(req.params);
    if (!u) return reply;
    if (!p.success) return reply.code(400).send({ error: 'invalid id' });
    return guard(reply, async () => {
      await requireRole(db, p.data.workspaceId, u.id, 'viewer');
      const repos = await listWorkspaceRepos(db, p.data.workspaceId);
      return { repos: await Promise.all(repos.map(repoView)), githubApp: !!d.gh };
    });
  });

  /** Repos the workspace's GitHub connection can push to (the dashboard adds the user's own list). */
  internal.get('/workspaces/:workspaceId/git/candidates', async (req, reply) => {
    const u = await actor(db, req, reply);
    const p = Ws.safeParse(req.params);
    const q = z.object({ q: z.string().max(100).optional() }).safeParse(req.query);
    if (!u) return reply;
    if (!p.success || !q.success) return reply.code(400).send({ error: 'invalid request' });
    return guard(reply, async () => {
      await requireRole(db, p.data.workspaceId, u.id, 'admin');
      const pat = await workspacePat(p.data.workspaceId);
      if (!pat) return { source: null, repos: [] };
      const access = await openGitAccess(null, { installationId: null }, async () => pat, d.githubApiBase);
      const repos = await listUserRepos(access!.octo, q.data.q ?? '').catch(() => []);
      return { source: 'connection', repos };
    });
  });

  const Add = z.object({
    owner: Name,
    name: Name,
    /** Set by the dashboard after it verified push access with the signed-in user's own GitHub token. */
    verified: z.object({ defaultBranch: z.string().max(250), private: z.boolean() }).optional(),
  });
  internal.post('/workspaces/:workspaceId/repos', async (req, reply) => {
    const u = await actor(db, req, reply);
    const p = Ws.safeParse(req.params);
    const b = Add.safeParse(req.body);
    if (!u) return reply;
    if (!p.success || !b.success) return reply.code(400).send({ error: 'invalid request' });
    return guard(reply, async () => {
      await requireRole(db, p.data.workspaceId, u.id, 'admin');
      const existing = await findRepo(db, 'github', b.data.owner, b.data.name);
      if (existing?.workspaceId === p.data.workspaceId)
        return { repo: await repoView(existing), created: false };
      if (existing?.workspaceId)
        throw new TenancyError(
          409,
          'This repository is already connected to another workspace. Ask its admins for an invite.',
        );
      // Prove the caller controls the repo: their own token (dashboard) or the workspace's GitHub connection.
      let info = b.data.verified ?? null;
      if (!info) {
        const pat = await workspacePat(p.data.workspaceId);
        if (!pat)
          throw new TenancyError(
            403,
            'Sign in with GitHub or add a GitHub connection so we can verify you can push to this repository.',
          );
        const access = await openGitAccess(null, { installationId: null }, async () => pat, d.githubApiBase);
        const r = await getRepoInfo(access!.octo, b.data.owner, b.data.name).catch(() => null);
        if (!r) throw new TenancyError(404, 'Repository not found, or the GitHub connection cannot see it.');
        if (!r.permissions.push)
          throw new TenancyError(403, 'The GitHub connection needs push access to this repository.');
        info = { defaultBranch: r.defaultBranch, private: r.private };
      }
      const installationId = d.gh ? await d.gh.repoInstallationId(b.data.owner, b.data.name) : null;
      let row: RepoRow | undefined;
      if (existing) {
        row = await claimRepo(db, existing.id, p.data.workspaceId, u.id);
        if (!row) throw new TenancyError(409, 'This repository was just claimed by another workspace.');
        row = await updateRepo(db, row.id, {
          defaultBranch: info.defaultBranch,
          private: info.private,
          ...(installationId ? { installationId } : {}),
        });
      } else {
        row = await upsertRepo(db, {
          owner: b.data.owner,
          name: b.data.name,
          workspaceId: p.data.workspaceId,
          defaultBranch: info.defaultBranch,
          private: info.private,
          installationId,
          addedBy: u.id,
        });
        if (row.workspaceId !== p.data.workspaceId)
          throw new TenancyError(409, 'This repository was just claimed by another workspace.');
      }
      await audit(db, {
        workspaceId: p.data.workspaceId,
        actorId: u.id,
        actorLogin: u.login,
        action: 'repo.add',
        target: `${row.owner}/${row.name}`,
      });
      return { repo: await repoView(row), created: true };
    });
  });

  internal.delete('/workspaces/:workspaceId/repos/:repoId', async (req, reply) => {
    const u = await actor(db, req, reply);
    const p = WsRepo.safeParse(req.params);
    if (!u) return reply;
    if (!p.success) return reply.code(400).send({ error: 'invalid id' });
    return guard(reply, async () => {
      await requireRole(db, p.data.workspaceId, u.id, 'admin');
      const r = await workspaceRepo(p.data.workspaceId, p.data.repoId);
      await deleteRepo(db, r.id);
      await audit(db, {
        workspaceId: p.data.workspaceId,
        actorId: u.id,
        actorLogin: u.login,
        action: 'repo.remove',
        target: `${r.owner}/${r.name}`,
      });
      return { ok: true };
    });
  });

  internal.get('/workspaces/:workspaceId/repos/:repoId/pulls', async (req, reply) => {
    const u = await actor(db, req, reply);
    const p = WsRepo.safeParse(req.params);
    if (!u) return reply;
    if (!p.success) return reply.code(400).send({ error: 'invalid id' });
    return guard(reply, async () => {
      await requireRole(db, p.data.workspaceId, u.id, 'viewer');
      const r = await workspaceRepo(p.data.workspaceId, p.data.repoId);
      const access = await d.gitAccess(r).catch(() => null);
      const runs = await listRuns(db, { repoId: r.id, limit: 200 });
      const latestByPr = new Map<number, ReturnType<typeof toRunSummary>>();
      for (const x of runs)
        if (x.run.prNumber && !latestByPr.has(x.run.prNumber))
          latestByPr.set(x.run.prNumber, toRunSummary(x.run, x.repo));
      if (!access) return { repo: await repoView(r), connected: false, pulls: [], branches: [] };
      const [pulls, branches] = await Promise.all([
        listOpenPulls(access.octo, r.owner, r.name).catch(() => []),
        listBranches(access.octo, r.owner, r.name).catch(() => []),
      ]);
      return {
        repo: await repoView(r),
        connected: true,
        pulls: pulls.map((pr) => ({ ...pr, lastRun: latestByPr.get(pr.number) ?? null })),
        branches,
      };
    });
  });

  /** Phase 10: the run's stand-in preview URL for a native app, e.g. app://android/com.example.app. */
  function appPreviewUrl(platform: string, app: string): string {
    return `app://${platform}/${encodeURIComponent(app)}`;
  }

  /** What the wizard shows about an app target, and why it can't start (if so). */
  function appTargetView(t: AiReviewConfig['target'], trusted: boolean) {
    const problem =
      t.build && !trusted
        ? 'Building the app runs repository code: mark this repository trusted in its settings first.'
        : !t.app && !t.appId
          ? 'Set the app id (package or bundle id) or a built app path in the repository settings.'
          : null;
    return {
      build: t.build ?? null,
      app: t.app ?? null,
      appId: t.appId ?? null,
      device: t.device ?? null,
      problem,
    };
  }

  // ── self-serve runs (9.4) ──
  const Target = z
    .object({
      repoId: z.uuid(),
      prNumber: z.number().int().positive().optional(),
      branch: z.string().min(1).max(250).optional(),
      previewUrl: z.url().max(2000).optional(),
      /** Phase 9.8: false = never write to GitHub for this run (old or closed PRs, dry runs). */
      report: z.boolean().optional(),
    })
    .refine((v) => !!v.prNumber !== !!v.branch, 'Pick a pull request or a branch');

  /** Everything the "New run" wizard needs to show before starting. Never starts anything. */
  async function preflight(userId: string, t: z.infer<typeof Target>) {
    const repo = await getRepo(db, t.repoId);
    if (!repo?.workspaceId) throw new TenancyError(404, 'Repository not found');
    await requireRole(db, repo.workspaceId, userId, 'member');
    const access = await d.gitAccess(repo).catch(() => null);
    if (!access)
      throw new TenancyError(
        409,
        'GitHub is not connected for this repository. Install the GitHub App or add a GitHub connection.',
      );
    let target: {
      branch: string;
      headSha: string;
      prNumber: number | null;
      title: string;
      body: string;
      baseSha: string | null;
      prState: 'open' | 'closed' | 'merged' | null;
    };
    try {
      if (t.prNumber) {
        const pr = await getPull(access.octo, repo.owner, repo.name, t.prNumber);
        target = {
          branch: pr.headRef,
          headSha: pr.headSha,
          prNumber: pr.number,
          title: pr.title,
          body: pr.body,
          baseSha: pr.baseSha,
          prState: pr.state,
        };
      } else {
        const sha = await branchHead(access.octo, repo.owner, repo.name, t.branch!);
        target = {
          branch: t.branch!,
          headSha: sha,
          prNumber: null,
          title: '',
          body: '',
          baseSha: null,
          prState: null,
        };
      }
    } catch {
      throw new TenancyError(
        404,
        t.prNumber ? `Pull request #${t.prNumber} not found` : `Branch ${t.branch} not found`,
      );
    }
    const { config, warnings } = await loadConfig(access.octo, repo, target.headSha);
    // Phase 10: native apps have no preview deployment; the run's "preview URL" names the app instead.
    const platform = config.target.platform;
    const appUrl = platform === 'web' ? null : appPreviewUrl(platform, config.target.appId ?? repo.name);
    const detected =
      t.previewUrl || appUrl
        ? null
        : await detectPreviewUrl(access.octo, repo.owner, repo.name, target.headSha, (env) =>
            globMatch(env, config.preview.environmentPattern),
          ).catch(() => null);
    const ai = d.secretsKey
      ? await resolveCredential(db, d.secretsKey, {
          workspaceId: repo.workspaceId,
          repoId: repo.id,
          kind: 'ai',
        })
      : null;
    return {
      repo,
      access,
      config,
      target,
      view: {
        repo: `${repo.owner}/${repo.name}`,
        ...target,
        body: target.body.slice(0, 2000),
        previewUrl: appUrl ?? t.previewUrl ?? detected?.url ?? null,
        previewSource: appUrl ? 'app' : t.previewUrl ? 'manual' : (detected?.source ?? null),
        platform,
        target: platform === 'web' ? null : appTargetView(config.target, repo.trusted),
        warnings,
        ai: aiView(ai, d.platformFallback, !!d.allowLocalCli),
        access: access.via,
      },
    };
  }

  internal.post('/runs/preflight', async (req, reply) => {
    const u = await actor(db, req, reply);
    const b = Target.safeParse(req.body);
    if (!u) return reply;
    if (!b.success) return reply.code(400).send({ error: b.error.issues[0]?.message ?? 'invalid request' });
    return guard(reply, async () => (await preflight(u.id, b.data)).view);
  });

  internal.post('/runs', async (req, reply) => {
    const u = await actor(db, req, reply);
    const b = Target.safeParse(req.body);
    if (!u) return reply;
    if (!b.success) return reply.code(400).send({ error: b.error.issues[0]?.message ?? 'invalid request' });
    return guard(reply, async () => {
      const pf = await preflight(u.id, b.data);
      if (!pf.view.ai.ready)
        return reply.code(409).send({
          error:
            pf.view.ai.problem === 'no_models'
              ? 'Pick a planner and executor model for the AI connection (workspace settings → Connections).'
              : pf.view.ai.problem === 'local_disabled'
                ? 'This workspace uses a local CLI account, which this server does not allow (ALLOW_LOCAL_CLI_PROVIDERS).'
                : 'Connect an AI provider in workspace settings → Connections first.',
          code: pf.view.ai.problem ?? 'no_ai',
        });
      const previewUrl = pf.view.previewUrl;
      if (!previewUrl)
        return reply
          .code(422)
          .send({ error: 'No preview deployment found for this commit. Paste its URL.', code: 'no_preview' });
      const isApp = pf.view.platform !== 'web';
      if (isApp && pf.view.target?.problem)
        return reply.code(422).send({ error: pf.view.target.problem, code: 'app_target' });
      if (!isApp && previewUrlDenied(previewUrl, d.triggers.denylist))
        return reply.code(422).send({ error: 'This URL is on the production denylist.', code: 'denied' });
      const ssrf = !isApp && d.checkPreviewUrl ? await d.checkPreviewUrl(previewUrl) : null;
      if (ssrf) return reply.code(422).send({ error: ssrf, code: 'unsafe_url' });
      const { repo, config, target } = pf;
      const over = d.triggers.quota && repo.workspaceId ? await d.triggers.quota(repo.workspaceId) : null;
      if (over) return reply.code(429).send({ error: over, code: 'quota' });
      const run = await createRun(db, {
        repoId: repo.id,
        branch: target.branch,
        headSha: target.headSha,
        baseSha: target.baseSha,
        prNumber: target.prNumber,
        trigger: 'manual',
        config,
        status: 'pending_preview',
        createdBy: u.id,
        meta: {
          ...(target.prNumber ? { prTitle: target.title, prBody: target.body } : {}),
          ...(b.data.report === false ? { quiet: true } : {}),
          warnings: pf.view.warnings,
          baseBranch: config.app.baseBranch,
          clickupTaskIds: extractTaskIds(
            [target.branch, target.title, target.body],
            config.report.clickup.taskIdPatterns,
          ),
        },
      });
      await cancelOlderRuns(db, repo.id, target.branch, run.id);
      await openStatus(d.triggers, run, repo, pf.view.warnings);
      const started = await startWithPreview(d.triggers, run, previewUrl);
      if (!started.ok) return reply.code(422).send({ error: started.reason });
      await audit(db, {
        workspaceId: repo.workspaceId,
        actorId: u.id,
        actorLogin: u.login,
        action: 'run.start',
        target: run.id,
        detail: { repo: `${repo.owner}/${repo.name}`, pr: target.prNumber, branch: target.branch },
      });
      return reply.code(201).send({ runId: run.id });
    });
  });
}

/** What the wizard shows about the AI side. Non-Claude connections need models picked (no safe defaults). */
function aiView(
  ai: { kind: string; source: string; meta: Record<string, unknown> } | null,
  platformFallback: boolean,
  allowLocalCli: boolean,
) {
  if (!ai)
    return {
      ready: platformFallback,
      provider: platformFallback ? 'platform' : null,
      source: null,
      model: null,
      problem: platformFallback ? null : 'no_ai',
    };
  const info = AI_PROVIDERS[ai.kind as AiProviderKind];
  if (info?.local) {
    // CLI accounts: no model is required (the CLI's own default is used), but the server must allow them.
    const model =
      typeof ai.meta.executorModel === 'string'
        ? ai.meta.executorModel
        : (info.defaultModels?.executor ?? '');
    return {
      ready: allowLocalCli,
      provider: info.label,
      source: ai.source,
      model: model || null,
      problem: allowLocalCli ? null : 'local_disabled',
    };
  }
  const pick = (v: unknown) => (typeof v === 'string' && v ? v : null);
  const planner = pick(ai.meta.plannerModel) ?? info?.defaultModels?.planner ?? null;
  const executor = pick(ai.meta.executorModel) ?? info?.defaultModels?.executor ?? planner;
  return {
    ready: Boolean(planner && executor),
    provider: info?.label ?? ai.kind,
    source: ai.source,
    model: executor,
    problem: planner && executor ? null : 'no_models',
  };
}
