import { describe, expect, it } from 'vitest';
import { RunController, reviewerNotesBlock } from '../src/run/controller.ts';
import { MemoryRecorder } from '../src/run/recorder.ts';
import { demoPlan, testConfig } from './helpers.ts';

const ctl = () =>
  new RunController({ runId: 'r', config: testConfig(), plan: demoPlan(), recorder: new MemoryRecorder() });

describe('reviewer notes carried across scenarios', () => {
  it('is empty until the reviewer says something', () => {
    expect(reviewerNotesBlock([])).toBe('');
  });

  it('keeps answers and instructions with the scenario they were given in', async () => {
    const c = ctl();
    c.rememberNote({
      kind: 'answer',
      question: 'Is 午前 shown above A001?',
      text: 'Yes',
      scenario: 'Slot label',
    });
    await c.handle('me', { v: 1, runId: 'r', ts: 0, type: 'instruct', text: 'Use ticket A002 next time' });
    c.rememberNote({ kind: 'answer', question: 'q', text: '   ' });
    const block = reviewerNotesBlock(c.reviewerNotes);
    expect(c.reviewerNotes).toHaveLength(2);
    expect(block).toContain('do not ask the same');
    expect(block).toContain('[Slot label] You asked: Is 午前 shown above A001? → Reviewer answered: Yes');
    expect(block).toContain('Reviewer instruction: Use ticket A002 next time');
  });

  it('skips the re-run instruction already shown on its own, clips long text and caps the list', () => {
    const c = ctl();
    c.rememberNote({ kind: 'rerun', text: 'check A002', scenario: null });
    expect(reviewerNotesBlock(c.reviewerNotes, 'check A002')).toBe('');
    c.rememberNote({ kind: 'instruction', text: 'x'.repeat(900) });
    expect(c.reviewerNotes.at(-1)?.text).toHaveLength(501);
    for (let i = 0; i < 30; i++) c.rememberNote({ kind: 'instruction', text: `n${i}` });
    expect(c.reviewerNotes).toHaveLength(20);
    expect(c.reviewerNotes.at(-1)?.text).toBe('n29');
  });
});
