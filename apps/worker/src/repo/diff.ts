import { globMatch, pathIncluded } from '@air/shared';
import { git } from './git.ts';

export type FileKind = 'ui' | 'api' | 'style' | 'other';

export interface ChangedFile {
  path: string;
  status: 'A' | 'M' | 'D' | 'R' | 'C' | 'T';
  kind: FileKind;
  oldPath?: string;
}

export interface DiffContext {
  files: ChangedFile[];
  /** Concatenated unified diffs (ranked, truncated to the budget). */
  diff: string;
  truncatedFiles: string[];
  skippedFiles: string[];
  routeHints: string[];
  commitMessages: string[];
  approxTokens: number;
}

const SKIP = [
  '**/pnpm-lock.yaml',
  '**/package-lock.json',
  '**/yarn.lock',
  '**/bun.lockb',
  '**/Cargo.lock',
  '**/poetry.lock',
  '**/*.min.js',
  '**/*.min.css',
  '**/*.map',
  '**/dist/**',
  '**/build/**',
  '**/.svelte-kit/**',
  '**/.next/**',
  '**/node_modules/**',
  '**/__snapshots__/**',
  '**/*.snap',
  '**/generated/**',
  '**/*.generated.*',
];
const BINARY =
  /\.(png|jpe?g|gif|webp|avif|ico|bmp|tiff?|pdf|zip|gz|tgz|woff2?|ttf|otf|eot|mp[34]|mov|webm|wasm|exe|dll|so|dylib)$/i;
const UI = /\.(svelte|vue|tsx|jsx|astro|html|hbs|ejs|erb|njk|liquid)$/i;
const STYLE = /\.(css|scss|sass|less|styl|pcss)$/i;
const API_HINT =
  /(^|\/)(api|server|routes?\/.*\+server|controllers?|handlers?|resolvers?|graphql|trpc)(\/|\.|$)|\+(page|layout)\.server\.|\.server\.[jt]s$/i;
const UI_DIR = /(^|\/)(components?|pages|views|routes|app|layouts?|screens|widgets)\//i;

export function isSkipped(path: string): boolean {
  return BINARY.test(path) || SKIP.some((g) => globMatch(path, g));
}

const TEST = /(\.|\/)(test|spec|e2e|stories)(\.|\/)|__tests__\//;

export function classify(path: string): FileKind {
  if (TEST.test(path)) return 'other';
  if (STYLE.test(path)) return 'style';
  if (API_HINT.test(path)) return 'api';
  if (UI.test(path) || (UI_DIR.test(path) && /\.[jt]s$/.test(path))) return 'ui';
  return 'other';
}

const RANK: Record<FileKind, number> = { ui: 0, api: 1, style: 2, other: 3 };

/** UI first, then API, styles, everything else; tests last within a kind; stable by path. */
export function rankFiles(files: ChangedFile[]): ChangedFile[] {
  const isTest = (p: string) => TEST.test(p);
  return [...files].sort(
    (a, b) =>
      RANK[a.kind] - RANK[b.kind] ||
      Number(isTest(a.path)) - Number(isTest(b.path)) ||
      Number(a.status === 'D') - Number(b.status === 'D') ||
      a.path.localeCompare(b.path),
  );
}

/**
 * Turns changed file paths into URL hints for frameworks with file-based routing, so the planner knows
 * where to start (SvelteKit, Next.js app/pages router, Nuxt, Astro, Remix-ish `routes/`).
 */
export function routeHints(paths: string[]): string[] {
  const out = new Set<string>();
  const clean = (segs: string[]) => {
    const kept = segs
      .filter((s) => !/^\(.*\)$/.test(s) && !s.startsWith('@') && !s.startsWith('_'))
      .map((s) =>
        s
          .replace(/^\[\[\.\.\.(.+)\]\]$/, ':$1*')
          .replace(/^\[\.\.\.(.+)\]$/, ':$1*')
          .replace(/^\[\[(.+)\]\]$/, ':$1?')
          .replace(/^\[(.+)\]$/, ':$1'),
      );
    return '/' + kept.join('/');
  };
  for (const p of paths) {
    let m: RegExpExecArray | null;
    if ((m = /(?:^|\/)src\/routes\/(.*?)\/?\+(page|layout|server)(\.server)?\.(svelte|[jt]s)$/.exec(p))) {
      out.add(`${clean(m[1] ? m[1].split('/') : [])} (SvelteKit ${m[2]}${m[3] ?? ''})`);
    } else if ((m = /(?:^|\/)app\/(.*?)\/?(page|route|layout)\.(tsx|jsx|ts|js|mdx)$/.exec(p))) {
      out.add(`${clean(m[1] ? m[1].split('/') : [])} (Next.js app ${m[2]})`);
    } else if ((m = /(?:^|\/)(?:src\/)?pages\/(.*)\.(tsx|jsx|ts|js|vue|astro|md|mdx)$/.exec(p))) {
      const segs = m[1]!.split('/');
      if (segs[0] === 'api') out.add(`${clean(segs)} (API route)`);
      else {
        if (segs.at(-1) === 'index') segs.pop();
        if (!segs.at(-1)?.startsWith('_'))
          out.add(
            `${clean(segs)} (${m[2] === 'vue' ? 'Nuxt' : m[2] === 'astro' ? 'Astro' : 'pages router'} page)`,
          );
      }
    } else if ((m = /(?:^|\/)app\/routes\/(.*)\.(tsx|jsx)$/.exec(p))) {
      const segs = m[1]!.split('.').filter((s) => s !== '_index');
      out.add(`/${segs.map((s) => (s.startsWith('$') ? `:${s.slice(1)}` : s)).join('/')} (Remix route)`);
    }
  }
  return [...out].sort();
}

export const CHARS_PER_TOKEN = 4;

/**
 * Builds the planner's view of a change (§5.15): name-status list filtered by `paths`, files ranked by
 * relevance, `-U5` diffs added until the token budget runs out; the rest are listed as truncated.
 */
export async function buildDiffContext(
  cwd: string,
  p: {
    baseSha: string | null;
    headSha: string;
    include: string[];
    exclude: string[];
    maxTokens?: number;
    perFileMaxTokens?: number;
  },
): Promise<DiffContext> {
  const maxChars = (p.maxTokens ?? 60_000) * CHARS_PER_TOKEN;
  const perFile = (p.perFileMaxTokens ?? 8_000) * CHARS_PER_TOKEN;
  const range = p.baseSha ? [p.baseSha, p.headSha] : [`${p.headSha}^!`];
  // No merge-base (first commit / unrelated history): diff the commit against its parent / empty tree.
  const nameStatus = await git(cwd, ['diff', '--name-status', '-M', '-z', ...range]).catch(() =>
    git(cwd, ['show', '--format=', '--name-status', '-M', '-z', p.headSha]),
  );
  const files: ChangedFile[] = [];
  const skipped: string[] = [];
  const parts = nameStatus.split('\0').filter(Boolean);
  for (let i = 0; i < parts.length;) {
    const code = parts[i++]!;
    const status = code[0] as ChangedFile['status'];
    const oldPath = status === 'R' || status === 'C' ? parts[i++] : undefined;
    const path = parts[i++];
    if (!path) break;
    if (!pathIncluded(path, p.include, p.exclude) || isSkipped(path)) {
      skipped.push(path);
      continue;
    }
    files.push({ path, status, kind: classify(path), ...(oldPath ? { oldPath } : {}) });
  }
  const ranked = rankFiles(files);

  const chunks: string[] = [];
  const truncated: string[] = [];
  let used = 0;
  for (const f of ranked) {
    if (f.status === 'D') {
      chunks.push(`diff --git a/${f.path} b/${f.path}\ndeleted file\n`);
      continue;
    }
    if (used >= maxChars) {
      truncated.push(f.path);
      continue;
    }
    let d = await git(cwd, [
      'diff',
      '-U5',
      '-M',
      '--no-color',
      ...range,
      '--',
      ...(f.oldPath ? [f.oldPath] : []),
      f.path,
    ]).catch(() => '');
    if (!d.trim()) continue;
    const room = Math.min(perFile, maxChars - used);
    if (d.length > room) {
      d = `${d.slice(0, room)}\n… [diff of ${f.path} truncated: ${Math.round(d.length / CHARS_PER_TOKEN)} tokens total]\n`;
      truncated.push(f.path);
    }
    used += d.length;
    chunks.push(d);
  }

  const log = p.baseSha
    ? await git(cwd, [
        'log',
        '--format=%s%n%b%x1e',
        '--no-merges',
        '-n',
        '30',
        `${p.baseSha}..${p.headSha}`,
      ]).catch(() => '')
    : await git(cwd, ['log', '--format=%s%n%b%x1e', '-n', '1', p.headSha]).catch(() => '');
  const commitMessages = log
    .split('\x1e')
    .map((m) => m.trim())
    .filter(Boolean);

  const diff = chunks.join('\n');
  return {
    files: ranked,
    diff,
    truncatedFiles: truncated,
    skippedFiles: skipped,
    routeHints: routeHints(ranked.map((f) => f.path)),
    commitMessages,
    approxTokens: Math.round(diff.length / CHARS_PER_TOKEN),
  };
}
