import { describe, expect, it } from 'vitest';
import type { Plan } from '@air/shared';
import { PlanEditor, slugify, uncoveredFiles } from './planEditor.svelte.ts';

const base = (): Plan => ({
  summary: 's',
  features: [
    {
      id: 'a',
      title: 'A',
      description: 'd',
      whatChanged: ['x'],
      howWeTest: 'h',
      reviewerChecklist: ['look'],
      outOfScope: [],
      clickupTaskIds: ['t1'],
      relatedFiles: ['src/a.svelte'],
    },
    {
      id: 'b',
      title: 'B',
      description: 'd',
      whatChanged: ['y'],
      howWeTest: 'h',
      reviewerChecklist: ['feel'],
      outOfScope: [],
      clickupTaskIds: [],
      relatedFiles: [],
    },
  ],
  scenarios: [
    {
      id: 'a1',
      featureId: 'a',
      title: 'A1',
      rationale: '',
      startPath: '/',
      steps: ['s'],
      expected: ['e'],
      risk: 'low',
      relatedFiles: [],
    },
    {
      id: 'b1',
      featureId: 'b',
      title: 'B1',
      rationale: '',
      startPath: '/',
      steps: ['s'],
      expected: ['e'],
      risk: 'low',
      relatedFiles: [],
    },
    {
      id: 'a2',
      featureId: 'a',
      title: 'A2',
      rationale: '',
      startPath: '/',
      steps: ['s'],
      expected: ['e'],
      risk: 'low',
      relatedFiles: [],
    },
  ],
});

describe('PlanEditor', () => {
  it('normalizes scenario order by feature and supports undo/redo', () => {
    const e = new PlanEditor(base());
    expect(e.valid).toBe(true);
    e.moveFeature('b', 'a');
    expect(e.plan.features.map((f) => f.id)).toEqual(['b', 'a']);
    expect(e.plan.scenarios.map((s) => s.id)).toEqual(['b1', 'a1', 'a2']);
    expect(e.dirty).toBe(true);
    e.undo();
    expect(e.plan.features.map((f) => f.id)).toEqual(['a', 'b']);
    expect(e.dirty).toBe(false);
    e.redo();
    expect(e.plan.features[0]?.id).toBe('b');
  });

  it('moves scenarios between features and flags empty features', () => {
    const e = new PlanEditor(base());
    e.moveScenario('b1', 'a', 'a1');
    expect(e.scenariosOf('a').map((s) => s.id)).toEqual(['b1', 'a1', 'a2']);
    expect(e.valid).toBe(false);
    expect(e.issuesFor('features.1')[0]?.message).toMatch(/no scenarios/);
  });

  it('merges features', () => {
    const e = new PlanEditor(base());
    e.mergeFeature('b', 'a');
    expect(e.plan.features.map((f) => f.id)).toEqual(['a']);
    expect(e.plan.features[0]?.reviewerChecklist).toEqual(['look', 'feel']);
    expect(e.scenariosOf('a')).toHaveLength(3);
    expect(e.valid).toBe(true);
  });

  it('adds features with unique slugs and a starter scenario', () => {
    const e = new PlanEditor(base());
    const id = e.addFeature('A');
    expect(id).toBe('a-2');
    expect(e.scenariosOf(id)).toHaveLength(1);
    expect(e.valid).toBe(false); // blank checklist / steps need filling
  });

  it('slugifies and finds uncovered files', () => {
    expect(slugify('Dark mode – toggle!', new Set())).toBe('dark-mode-toggle');
    expect(
      uncoveredFiles(base(), [
        { path: 'src/a.svelte', kind: 'ui' },
        { path: 'src/b.svelte', kind: 'ui' },
        { path: 'README.md', kind: 'other' },
      ]),
    ).toEqual(['src/b.svelte']);
  });
});
