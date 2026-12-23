import type { RestOctokit } from './index.ts';
import { findPullRequest, readRepoFile } from './index.ts';

export interface SpecFile {
  path: string;
  content: string;
}

export interface SpecsPrInput {
  owner: string;
  repo: string;
  /** The tested branch: the PR targets it. */
  baseBranch: string;
  /** The tested commit: the spec branch is created from it. */
  headSha: string;
  branch: string;
  files: SpecFile[];
  title: string;
  body: string;
}

const CONFIG_NAMES = [
  'playwright.config.ts',
  'playwright.config.js',
  'playwright.config.mjs',
  'playwright.config.cjs',
];

/** Whether the repo already has a Playwright config at `ref` (we never overwrite one). */
export async function hasPlaywrightConfig(octo: RestOctokit, owner: string, repo: string, ref: string) {
  for (const p of CONFIG_NAMES) if ((await readRepoFile(octo, owner, repo, p, ref)) !== null) return true;
  return false;
}

/**
 * Commits only the spec files on `branch` (created from the tested commit, force-moved on regeneration)
 * through the git data API, then opens a PR into the tested branch or updates the open one.
 */
export async function openSpecsPullRequest(
  octo: RestOctokit,
  p: SpecsPrInput,
): Promise<{ url: string; number: number }> {
  const { owner, repo } = p;
  const base = await octo.rest.git.getCommit({ owner, repo, commit_sha: p.headSha });
  const tree = await octo.rest.git.createTree({
    owner,
    repo,
    base_tree: base.data.tree.sha,
    tree: p.files.map((f) => ({
      path: f.path,
      mode: '100644' as const,
      type: 'blob' as const,
      content: f.content,
    })),
  });
  const commit = await octo.rest.git.createCommit({
    owner,
    repo,
    message: `test: add AI-generated regression specs\n\n${p.files.map((f) => `- ${f.path}`).join('\n')}`,
    tree: tree.data.sha,
    parents: [p.headSha],
  });
  try {
    await octo.rest.git.createRef({ owner, repo, ref: `refs/heads/${p.branch}`, sha: commit.data.sha });
  } catch (e) {
    if ((e as { status?: number }).status !== 422) throw e; // 422: the branch exists → move it
    await octo.rest.git.updateRef({
      owner,
      repo,
      ref: `heads/${p.branch}`,
      sha: commit.data.sha,
      force: true,
    });
  }
  const open = await findPullRequest(octo, owner, repo, p.branch);
  if (open) {
    const res = await octo.rest.pulls.update({
      owner,
      repo,
      pull_number: open.number,
      title: p.title,
      body: p.body,
    });
    return { url: res.data.html_url, number: res.data.number };
  }
  const res = await octo.rest.pulls.create({
    owner,
    repo,
    head: p.branch,
    base: p.baseBranch,
    title: p.title,
    body: p.body,
  });
  return { url: res.data.html_url, number: res.data.number };
}

export const PLAYWRIGHT_CONFIG_SUGGESTION = `import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  use: {
    baseURL: process.env.BASE_URL ?? 'http://localhost:5173',
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});`;
