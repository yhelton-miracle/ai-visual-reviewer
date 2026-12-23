import { describe, expect, it } from 'vitest';
import { Plan, estimateFeatureMinutes, planJsonSchema } from '../src/index.ts';

const feature = (id: string) => ({
  id,
  title: 'T',
  description: 'D',
  whatChanged: [],
  howWeTest: 'H',
  reviewerChecklist: ['Looks right'],
});
const scenario = (id: string, featureId: string) => ({
  id,
  featureId,
  title: 'S',
  rationale: 'R',
  startPath: '/',
  steps: ['do'],
  expected: ['see'],
  risk: 'low' as const,
});

describe('Plan schema', () => {
  it('accepts a valid plan and fills defaults', () => {
    const p = Plan.parse({ summary: 's', features: [feature('a')], scenarios: [scenario('s1', 'a')] });
    expect(p.features[0]?.outOfScope).toEqual([]);
    expect(p.scenarios[0]?.relatedFiles).toEqual([]);
  });
  it('rejects unknown feature references, empty features and duplicate ids', () => {
    const r = Plan.safeParse({
      summary: 's',
      features: [feature('a'), feature('b'), feature('a')],
      scenarios: [scenario('s1', 'a'), scenario('s1', 'zzz')],
    });
    expect(r.success).toBe(false);
    const msgs = r.error!.issues.map((i) => i.message).join('\n');
    expect(msgs).toMatch(/unknown feature "zzz"/);
    expect(msgs).toMatch(/feature "b" has no scenarios/);
    expect(msgs).toMatch(/duplicate feature id "a"/);
    expect(msgs).toMatch(/duplicate scenario id "s1"/);
  });
  it('produces a JSON schema for the planner tool', () => {
    const js = planJsonSchema();
    expect(js.type).toBe('object');
    expect(JSON.stringify(js)).toContain('reviewerChecklist');
  });
  it('estimates duration', () => {
    expect(estimateFeatureMinutes([{ steps: ['a', 'b', 'c'] }])).toBeGreaterThanOrEqual(1);
  });
});

describe('planOutputSchema', () => {
  it('is structured-output safe', async () => {
    const { planOutputSchema } = await import('../src/index.ts');
    const s = JSON.stringify(planOutputSchema());
    for (const bad of ['minItems', 'maxItems', 'pattern', 'minLength', '"default"', '$schema'])
      expect(s).not.toContain(bad);
    const walk = (n: unknown): void => {
      if (!n || typeof n !== 'object') return;
      const o = n as Record<string, unknown>;
      if (o.type === 'object') {
        expect(o.additionalProperties).toBe(false);
        expect((o.required as string[]).sort()).toEqual(Object.keys(o.properties as object).sort());
      }
      Object.values(o).forEach(walk);
    };
    walk(planOutputSchema());
  });
});
