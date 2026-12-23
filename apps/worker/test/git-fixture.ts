import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

/** A throwaway git repo with a `main` commit and a feature branch on top. */
export function makeRepo(files: {
  base: Record<string, string>;
  head: Record<string, string>;
  message?: string;
}) {
  const dir = mkdtempSync(join(tmpdir(), 'air-fixture-'));
  const g = (...args: string[]) =>
    execFileSync('git', args, {
      cwd: dir,
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: 't',
        GIT_AUTHOR_EMAIL: 't@t',
        GIT_COMMITTER_NAME: 't',
        GIT_COMMITTER_EMAIL: 't@t',
      },
    })
      .toString()
      .trim();
  const write = (fs: Record<string, string>) => {
    for (const [p, c] of Object.entries(fs)) {
      mkdirSync(dirname(join(dir, p)), { recursive: true });
      writeFileSync(join(dir, p), c);
    }
  };
  g('init', '-q', '-b', 'main');
  write(files.base);
  g('add', '-A');
  g('commit', '-q', '-m', 'base');
  const baseSha = g('rev-parse', 'HEAD');
  g('checkout', '-q', '-b', 'feat/notes');
  write(files.head);
  g('add', '-A');
  g('commit', '-q', '-m', files.message ?? 'feat: notes');
  const headSha = g('rev-parse', 'HEAD');
  g('checkout', '-q', 'main');
  return { dir, baseSha, headSha, url: `file://${dir}` };
}
