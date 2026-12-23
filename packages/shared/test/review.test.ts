import { describe, expect, it } from 'vitest';
import { eligibleForSpecs } from '../src/specs.ts';
import {
  escapeGithub,
  escapeSlack,
  reviewResult,
  toClickupMarkdown,
  toGithubMarkdown,
  toSlackBlocks,
  type ReviewReport,
} from '../src/index.ts';

const report: ReviewReport = {
  version: 2,
  run: {
    id: 'r1',
    repo: 'acme/shop',
    branch: 'feat/notes',
    headSha: 'abcdef1234',
    prNumber: 42,
    prTitle: 'Notes <beta>',
    prUrl: 'https://github.com/acme/shop/pull/42',
  },
  reviewer: 'yuki',
  submittedAt: '2026-12-23T10:00:00.000Z',
  overallComment: 'Nice work!\n<!channel> @here please check *this*',
  result: 'changes_requested',
  reviewUrl: 'https://air.test/runs/r1/review',
  general: [],
  features: [
    {
      id: 'f1',
      title: 'Create notes',
      status: 'done',
      outcome: 'changes_requested',
      attempts: 2,
      checklist: [
        { item: 'Labels read naturally', state: 'confirmed' },
        { item: 'Error is polite', state: 'not_confirmed' },
      ],
      clickupTaskIds: ['86abc'],
      skipReason: null,
      evidenceUrl: 'https://air.test/runs/r1/report#feature-f1',
      items: [
        {
          id: 'i1',
          kind: 'bug',
          severity: 'major',
          body: 'Title disappears <script>alert(1)</script> @alice [x](javascript:1)',
          checklistItem: null,
          screenshotUrl: 'https://air.test/runs/r1/feedback/i1/screenshot',
          source: 'human',
          author: 'yuki',
        },
        {
          id: 'i2',
          kind: 'insufficient',
          severity: 'minor',
          body: 'Error text is terse',
          checklistItem: 'Error is polite',
          screenshotUrl: null,
          source: 'ai_suggestion',
          author: 'yuki',
        },
      ],
    },
    {
      id: 'f2',
      title: 'Settings',
      status: 'done',
      outcome: 'accepted',
      attempts: 1,
      checklist: [],
      clickupTaskIds: [],
      skipReason: null,
      evidenceUrl: 'https://air.test/runs/r1/report#feature-f2',
      items: [],
    },
    {
      id: 'f3',
      title: 'Delete',
      status: 'skipped',
      outcome: 'not_tested',
      attempts: 0,
      checklist: [],
      clickupTaskIds: [],
      skipReason: 'Backend not deployed',
      evidenceUrl: 'https://air.test/runs/r1/report#feature-f3',
      items: [],
    },
  ],
};

describe('review renderers', () => {
  it('derives the overall result', () => {
    expect(reviewResult([{ outcome: 'accepted' }, { outcome: 'not_tested' }])).toBe('approved');
    expect(reviewResult([{ outcome: 'not_tested' }])).toBe('not_tested');
    expect(reviewResult([{ outcome: 'accepted' }, { outcome: 'changes_requested' }])).toBe(
      'changes_requested',
    );
  });

  it('escapes user text per destination', () => {
    expect(escapeGithub('<b>@bob</b> *x*')).toBe('&lt;b&gt;@\u200bbob&lt;/b&gt; \\*x\\*');
    expect(escapeSlack('<!channel> @here & *bold*')).toBe(
      '&lt;!channel&gt; @\u200bhere &amp; \u200b*\u200bbold\u200b*\u200b',
    );
  });

  it('renders GitHub markdown', () => {
    const md = toGithubMarkdown(report);
    expect(md.startsWith('<!-- ai-visual-review -->')).toBe(true);
    expect(md).not.toContain('<script>');
    expect(md).not.toContain('<!channel>');
    expect(md).not.toMatch(/@alice/);
    expect(md).toMatchSnapshot();
  });

  it('renders Slack blocks with thread replies and mentions only on changes requested', () => {
    const out = toSlackBlocks(report, {
      threadPerFeature: true,
      mentionOnChangesRequested: ['U123', 'S999'],
    });
    const json = JSON.stringify(out);
    expect(json).not.toContain('<!channel>');
    expect(json).not.toContain('<script>');
    expect(json).toContain('<@U123> <!subteam^S999>');
    expect(out.replies).toHaveLength(3);
    expect(out).toMatchSnapshot();
    const ok = toSlackBlocks(
      { ...report, result: 'approved' },
      { threadPerFeature: false, mentionOnChangesRequested: ['U123'] },
    );
    expect(JSON.stringify(ok)).not.toContain('<@U123>');
    expect(ok.replies).toHaveLength(0);
  });

  it('renders ClickUp comments limited to mapped features', () => {
    const all = toClickupMarkdown(report);
    expect(all).toContain('Settings');
    const only = toClickupMarkdown(report, ['f1']);
    expect(only).not.toContain('Settings');
    expect(only).not.toMatch(/@alice/);
    expect(only).toMatchSnapshot();
  });
});

describe('eligibleForSpecs', () => {
  it('keeps the latest attempt approved by a human', () => {
    const sc = (
      planScenarioId: string,
      attempt: number,
      status: string,
      humanVerdict: string | null,
      featureId = 'f1',
    ) => ({
      planScenarioId,
      attempt,
      status,
      humanVerdict,
      featureId,
    });
    const out = eligibleForSpecs(
      [
        sc('a', 1, 'failed', null),
        sc('a', 2, 'passed', null),
        sc('b', 1, 'passed', 'fail'),
        sc('c', 1, 'failed', 'pass', 'f2'),
        sc('d', 1, 'passed', null, 'f2'),
      ],
      new Map([
        ['f1', 'accepted'],
        ['f2', 'changes_requested'],
      ]),
    );
    expect(out.map((s) => `${s.planScenarioId}${s.attempt}`)).toEqual(['a2', 'c1']);
  });
});
