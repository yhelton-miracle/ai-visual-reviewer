import { afterAll, describe, expect, it } from 'vitest';
import { rmSync } from 'node:fs';
import {
  buildDiffContext,
  classify,
  isSkipped,
  rankFiles,
  routeHints,
  type ChangedFile,
} from '../src/repo/diff.ts';
import { checkout } from '../src/repo/checkout.ts';
import { makeRepo } from './git-fixture.ts';

describe('classify / skip / rank', () => {
  it('classifies files by kind', () => {
    expect(classify('src/routes/notes/+page.svelte')).toBe('ui');
    expect(classify('src/lib/components/NoteCard.ts')).toBe('ui');
    expect(classify('src/routes/api/notes/+server.ts')).toBe('api');
    expect(classify('src/routes/notes/+page.server.ts')).toBe('api');
    expect(classify('src/app.css')).toBe('style');
    expect(classify('README.md')).toBe('other');
  });

  it('skips lockfiles, generated output and binaries', () => {
    expect(isSkipped('pnpm-lock.yaml')).toBe(true);
    expect(isSkipped('apps/web/package-lock.json')).toBe(true);
    expect(isSkipped('dist/index.js')).toBe(true);
    expect(isSkipped('static/logo.png')).toBe(true);
    expect(isSkipped('src/app.min.js')).toBe(true);
    expect(isSkipped('src/routes/+page.svelte')).toBe(false);
  });

  it('ranks UI > API > styles > other, tests last', () => {
    const f = (path: string): ChangedFile => ({ path, status: 'M', kind: classify(path) });
    const ranked = rankFiles([
      f('README.md'),
      f('src/app.css'),
      f('src/routes/api/x/+server.ts'),
      f('src/routes/x/+page.test.ts'),
      f('src/routes/x/+page.svelte'),
    ]);
    expect(ranked.map((r) => r.path)).toEqual([
      'src/routes/x/+page.svelte',
      'src/routes/api/x/+server.ts',
      'src/app.css',
      'README.md',
      'src/routes/x/+page.test.ts',
    ]);
  });
});

describe('routeHints', () => {
  it('maps SvelteKit, Next, Nuxt and Remix files to URLs', () => {
    expect(
      routeHints([
        'src/routes/+page.svelte',
        'src/routes/(app)/notes/[id]/+page.svelte',
        'src/routes/api/notes/+server.ts',
        'app/settings/profile/page.tsx',
        'app/blog/[...slug]/page.tsx',
        'pages/about.tsx',
        'pages/index.vue',
        'pages/api/hello.ts',
        'app/routes/users.$id.tsx',
        'src/lib/util.ts',
      ]),
    ).toEqual([
      '/ (Nuxt page)',
      '/ (SvelteKit page)',
      '/about (pages router page)',
      '/api/hello (API route)',
      '/api/notes (SvelteKit server)',
      '/blog/:slug* (Next.js app page)',
      '/notes/:id (SvelteKit page)',
      '/settings/profile (Next.js app page)',
      '/users/:id (Remix route)',
    ]);
  });
});

describe('buildDiffContext (real git)', () => {
  const big = Array.from({ length: 4000 }, (_, i) => `line ${i} ${'x'.repeat(40)}`).join('\n');
  const repo = makeRepo({
    base: {
      'src/routes/+page.svelte': '<h1>Home</h1>\n',
      'README.md': '# app\n',
      'pnpm-lock.yaml': 'a: 1\n',
    },
    head: {
      'src/routes/+page.svelte': '<h1>Home</h1>\n<a href="/notes">Notes</a>\n',
      'src/routes/notes/+page.svelte': '<h1>Notes</h1>\n',
      'src/app.css': 'h1 { color: red }\n',
      'docs/huge.md': big,
      'pnpm-lock.yaml': 'a: 2\n',
      'internal/secret-plan.md': 'excluded\n',
    },
    message: 'feat: notes page\n\nCloses CU-abc123',
  });
  afterAll(() => rmSync(repo.dir, { recursive: true, force: true }));

  it('checks out head, finds the merge-base and builds a ranked, budgeted diff', async () => {
    const co = await checkout({ cloneUrl: repo.url, headSha: repo.headSha, baseBranch: 'main' });
    try {
      expect(co.baseSha).toBe(repo.baseSha);
      const ctx = await buildDiffContext(co.dir, {
        baseSha: co.baseSha,
        headSha: repo.headSha,
        include: ['**'],
        exclude: ['internal/**'],
        maxTokens: 2_000,
        perFileMaxTokens: 1_500,
      });
      expect(ctx.files.map((f) => f.path)).toEqual([
        'src/routes/+page.svelte',
        'src/routes/notes/+page.svelte',
        'src/app.css',
        'docs/huge.md',
      ]);
      expect(ctx.skippedFiles.sort()).toEqual(['internal/secret-plan.md', 'pnpm-lock.yaml']);
      expect(ctx.truncatedFiles).toEqual(['docs/huge.md']);
      expect(ctx.diff).toContain('[diff of docs/huge.md truncated');
      expect(ctx.diff.indexOf('notes/+page.svelte')).toBeLessThan(ctx.diff.indexOf('app.css'));
      expect(ctx.approxTokens).toBeLessThanOrEqual(2_100);
      expect(ctx.routeHints).toEqual(['/ (SvelteKit page)', '/notes (SvelteKit page)']);
      expect(ctx.commitMessages[0]).toContain('Closes CU-abc123');
    } finally {
      await co.dispose();
    }
  });
});
