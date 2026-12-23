import { describe, expect, it } from 'vitest';
import { ConfigError, parseConfig } from '../src/index.ts';

const FULL = `
version: 1
app:
  description: "B2B invoicing app."
  baseBranch: main
preview:
  source: github-deployments
  environmentPattern: "Preview*"
auth:
  setupScript: e2e/ai-review.setup.ts
  secrets: [TEST_USER_EMAIL, TEST_USER_PASSWORD]
allowedOrigins: ["https://*.vercel.app"]
paths: { include: ["src/**"], exclude: ["**/*.test.ts"] }
limits: { maxScenarios: 8, maxStepsPerScenario: 40, maxRunMinutes: 30, maxCostUsd: 5 }
review:
  requirePlanApproval: true
  startMode: paused
  stepDelayMs: 800
  riskyKeywords: [delete]
  askHumanTimeoutMinutes: 15
  mode: guided
  afterBriefing: playing
  pauseWhileCommenting: true
  featureIdleTimeoutMinutes: 30
report:
  github: { enabled: true, mode: comment }
  clickup: { enabled: true, workspaceId: "9012345678", taskIdPatterns: ["CU-([a-z0-9]+)"], attachScreenshots: false }
  slack: { enabled: true, channel: "C0123456789", threadPerFeature: true, mentionOnChangesRequested: [], uploadScreenshots: false }
specs: { outputDir: e2e/ai-generated }
`;

describe('config parser', () => {
  it('parses a full valid config', () => {
    const c = parseConfig(FULL);
    expect(c.auth.secrets).toEqual(['TEST_USER_EMAIL', 'TEST_USER_PASSWORD']);
    expect(c.report.slack.channel).toBe('C0123456789');
    expect(c.review.riskyKeywords).toEqual(['delete']);
  });

  it('applies defaults for a minimal config', () => {
    const c = parseConfig('version: 1\n');
    expect(c.limits.maxScenarios).toBe(8);
    expect(c.review.mode).toBe('guided');
    expect(c.review.startMode).toBe('paused');
    expect(c.review.riskyKeywords).toContain('delete');
    expect(c.report.github.enabled).toBe(true);
    expect(c.report.clickup.taskIdPatterns.length).toBeGreaterThan(0);
    expect(c.specs.outputDir).toBe('e2e/ai-generated');
  });

  it('applies nested defaults inside partially specified sections', () => {
    const c = parseConfig('version: 1\nreview:\n  startMode: playing\n');
    expect(c.review.startMode).toBe('playing');
    expect(c.review.stepDelayMs).toBe(800);
  });

  it('empty file → defaults', () => {
    expect(parseConfig('').version).toBe(1);
    expect(parseConfig(null).review.mode).toBe('guided');
  });

  it('rejects unknown keys with a clear message', () => {
    try {
      parseConfig('version: 1\nreview:\n  startmode: paused\n');
      expect.fail('should throw');
    } catch (e) {
      expect(e).toBeInstanceOf(ConfigError);
      expect((e as ConfigError).issues[0]).toMatch(/review: unknown key\(s\) "startmode"/);
    }
  });

  it('rejects top-level unknown keys and bad values', () => {
    expect(() => parseConfig('version: 1\nfoo: 1\n')).toThrow(/unknown key/);
    expect(() => parseConfig('version: 2\n')).toThrow(ConfigError);
    expect(() => parseConfig('version: 1\nauth: { secrets: [lowercase] }\n')).toThrow(/UPPER_SNAKE_CASE/);
    expect(() => parseConfig('version: 1\nreport: { clickup: { taskIdPatterns: ["("] } }\n')).toThrow(
      /regular/,
    );
  });

  it('reports YAML syntax errors', () => {
    expect(() => parseConfig('version: [1\n')).toThrow(/YAML syntax/);
  });
});
