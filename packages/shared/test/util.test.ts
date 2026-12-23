import { describe, expect, it } from 'vitest';
import { extractTaskIds, isCustomTaskId, originAllowed, pathIncluded } from '../src/index.ts';

describe('util', () => {
  it('matches origins by glob', () => {
    expect(originAllowed('https://pr-1.vercel.app', ['https://*.vercel.app'])).toBe(true);
    expect(originAllowed('https://evil.com', ['https://*.vercel.app'])).toBe(false);
    expect(originAllowed('http://localhost:5174', ['http://localhost:*'])).toBe(true);
  });
  it('filters paths', () => {
    expect(pathIncluded('src/a.ts', ['src/**'], ['**/*.test.ts'])).toBe(true);
    expect(pathIncluded('src/a.test.ts', ['src/**'], ['**/*.test.ts'])).toBe(false);
    expect(pathIncluded('docs/x.md', ['src/**'], [])).toBe(false);
  });
  it('extracts ClickUp task ids', () => {
    const patterns = ['CU-([a-z0-9]+)', 'app\\.clickup\\.com/t/([a-z0-9]+)', '\\b([A-Z]{2,10}-\\d+)\\b'];
    const ids = extractTaskIds(
      ['feature/CU-86abc123-drafts', 'Closes https://app.clickup.com/t/86xyz9 and ENG-42', null],
      patterns,
    );
    expect(ids).toEqual(expect.arrayContaining(['86abc123', '86xyz9', 'ENG-42']));
    expect(isCustomTaskId('ENG-42')).toBe(true);
    expect(isCustomTaskId('86xyz9')).toBe(false);
  });
});
