import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { git } from './git.ts';

export interface CheckoutParams {
  /** https://github.com/o/r.git, or file:///… in tests. */
  cloneUrl: string;
  /** GitHub installation token (never written to disk or logs). */
  token?: string | null;
  headSha: string;
  /** PR base commit when known. */
  baseSha?: string | null;
  baseBranch: string;
}

export interface Checkout {
  dir: string;
  headSha: string;
  /** merge-base of head and the base branch/commit, or null when unrelated/unknown. */
  baseSha: string | null;
  dispose(): Promise<void>;
}

/**
 * Partial clone of the commit under review (§5.15). Blobs are fetched lazily, so diffing a big repo stays
 * cheap; the base is the merge-base with the PR base (or the base branch), not the branch tip.
 */
export async function checkout(p: CheckoutParams): Promise<Checkout> {
  const dir = await mkdtemp(join(tmpdir(), 'air-repo-'));
  const auth = p.token ? Buffer.from(`x-access-token:${p.token}`).toString('base64') : undefined;
  const o = auth ? { auth } : {};
  try {
    await git(dir, ['init', '-q']);
    await git(dir, ['remote', 'add', 'origin', p.cloneUrl]);
    const filter = p.cloneUrl.startsWith('file://') ? [] : ['--filter=blob:none'];
    await git(
      dir,
      [
        'fetch',
        '-q',
        ...filter,
        'origin',
        p.headSha,
        `+refs/heads/${p.baseBranch}:refs/remotes/origin/${p.baseBranch}`,
      ],
      o,
    ).catch(
      // base branch may not exist (e.g. renamed) → fetch head alone
      () => git(dir, ['fetch', '-q', ...filter, 'origin', p.headSha], o),
    );
    if (p.baseSha) await git(dir, ['fetch', '-q', ...filter, 'origin', p.baseSha], o).catch(() => '');
    await git(dir, ['-c', 'advice.detachedHead=false', 'checkout', '-q', p.headSha], o);
    const baseRef = p.baseSha ?? `refs/remotes/origin/${p.baseBranch}`;
    const mergeBase = (await git(dir, ['merge-base', p.headSha, baseRef]).catch(() => '')).trim() || null;
    return {
      dir,
      headSha: p.headSha,
      baseSha: mergeBase,
      dispose: () => rm(dir, { recursive: true, force: true }),
    };
  } catch (e) {
    await rm(dir, { recursive: true, force: true });
    throw e;
  }
}
