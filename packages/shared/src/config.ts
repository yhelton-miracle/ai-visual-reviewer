import { parse as parseYaml } from 'yaml';
import { z } from 'zod';

const DEFAULT_RISKY = [
  'delete',
  'remove',
  'pay',
  'purchase',
  'send',
  'invite',
  'transfer',
  'cancel subscription',
];

const regexString = z.string().refine(
  (s) => {
    try {
      new RegExp(s);
      return true;
    } catch {
      return false;
    }
  },
  { message: 'invalid regular expression' },
);

/** Where scenarios run (Phase 10). */
export const Platform = z.enum(['web', 'android', 'ios', 'macos']);
export type Platform = z.infer<typeof Platform>;
export const isAppPlatform = (p: Platform) => p !== 'web';

/** `.ai-review.yml` in the target repo (§3.1). Unknown keys are rejected everywhere. */
export const AiReviewConfig = z.strictObject({
  version: z.literal(1),
  app: z
    .strictObject({
      description: z.string().default(''),
      baseBranch: z.string().default('main'),
    })
    .prefault({}),
  preview: z
    .strictObject({
      source: z.enum(['github-deployments', 'api']).default('github-deployments'),
      environmentPattern: z.string().default('Preview*'),
    })
    .prefault({}),
  auth: z
    .strictObject({
      setupScript: z.string().optional(),
      secrets: z
        .array(z.string().regex(/^[A-Z][A-Z0-9_]*$/, 'secret names must be UPPER_SNAKE_CASE'))
        .default([]),
    })
    .prefault({}),
  allowedOrigins: z.array(z.string()).default([]),
  /**
   * Phase 10: what the agent drives. `web` (default) is the preview URL in Chromium; the others are a
   * native app on an emulator, simulator or this Mac, driven through Appium.
   */
  target: z
    .strictObject({
      platform: Platform.default('web'),
      /** Shell command run in the checkout to build the app (repo code: trusted repos only). */
      build: z.string().max(2000).optional(),
      /** The built app (.apk, simulator .app, macOS .app), relative to the checkout or absolute. */
      app: z.string().max(500).optional(),
      /** Android package / iOS or macOS bundle id. Without `app`, the installed app is launched. */
      appId: z.string().max(200).optional(),
      /** Emulator serial / simulator name or UDID. Default: the first running device. */
      device: z.string().max(200).optional(),
      /** Android: `adb reverse` these ports so the app reaches a backend on this machine as localhost. */
      reversePorts: z.array(z.int().min(1).max(65535)).max(10).default([]),
      /** Clear the app's data before every scenario (default: keep it, like a logged-in browser). */
      resetBetweenScenarios: z.boolean().default(false),
    })
    .prefault({}),
  paths: z
    .strictObject({
      include: z.array(z.string()).default(['**']),
      exclude: z.array(z.string()).default([]),
    })
    .prefault({}),
  limits: z
    .strictObject({
      maxScenarios: z.int().min(1).max(20).default(8),
      maxStepsPerScenario: z.int().min(1).max(200).default(40),
      maxRunMinutes: z.number().positive().default(30),
      maxCostUsd: z.number().positive().default(5),
    })
    .prefault({}),
  review: z
    .strictObject({
      requirePlanApproval: z.boolean().default(true),
      startMode: z.enum(['paused', 'playing']).default('paused'),
      stepDelayMs: z.int().min(0).max(10_000).default(800),
      riskyKeywords: z.array(z.string()).default(DEFAULT_RISKY),
      askHumanTimeoutMinutes: z.number().positive().default(15),
      mode: z.enum(['guided', 'continuous']).default('guided'),
      afterBriefing: z.enum(['playing', 'paused']).default('playing'),
      pauseWhileCommenting: z.boolean().default(true),
      featureIdleTimeoutMinutes: z.number().positive().default(30),
    })
    .prefault({}),
  report: z
    .strictObject({
      github: z
        .strictObject({
          enabled: z.boolean().default(true),
          mode: z.enum(['comment', 'review']).default('comment'),
        })
        .prefault({}),
      clickup: z
        .strictObject({
          enabled: z.boolean().default(false),
          workspaceId: z.string().optional(),
          taskIdPatterns: z
            .array(regexString)
            .default(['CU-([a-z0-9]+)', 'app\\.clickup\\.com/t/([a-z0-9]+)', '\\b([A-Z]{2,10}-\\d+)\\b']),
          attachScreenshots: z.boolean().default(false),
        })
        .prefault({}),
      slack: z
        .strictObject({
          enabled: z.boolean().default(false),
          channel: z.string().optional(),
          threadPerFeature: z.boolean().default(true),
          mentionOnChangesRequested: z.array(z.string()).default([]),
          uploadScreenshots: z.boolean().default(false),
        })
        .prefault({}),
    })
    .prefault({}),
  specs: z
    .strictObject({
      outputDir: z.string().default('e2e/ai-generated'),
    })
    .prefault({}),
});
export type AiReviewConfig = z.infer<typeof AiReviewConfig>;

export class ConfigError extends Error {
  readonly issues: string[];
  constructor(issues: string[]) {
    super(`Invalid .ai-review.yml:\n${issues.map((i) => `  - ${i}`).join('\n')}`);
    this.name = 'ConfigError';
    this.issues = issues;
  }
}

function formatIssues(err: z.ZodError): string[] {
  return err.issues.map((i) => {
    const path = i.path.length ? i.path.join('.') : '(root)';
    if (i.code === 'unrecognized_keys')
      return `${path}: unknown key(s) ${i.keys.map((k) => `"${k}"`).join(', ')}`;
    return `${path}: ${i.message}`;
  });
}

/** Parse an already-decoded object (e.g. from DB jsonb). */
export function parseConfigObject(input: unknown): AiReviewConfig {
  const r = AiReviewConfig.safeParse(input);
  if (!r.success) throw new ConfigError(formatIssues(r.error));
  return r.data;
}

/** Parse YAML text. Empty/missing file → defaults. */
export function parseConfig(yamlText: string | null | undefined): AiReviewConfig {
  if (!yamlText || !yamlText.trim()) return defaultConfig();
  let raw: unknown;
  try {
    raw = parseYaml(yamlText);
  } catch (e) {
    throw new ConfigError([`YAML syntax error: ${(e as Error).message}`]);
  }
  return parseConfigObject(raw ?? { version: 1 });
}

export function defaultConfig(): AiReviewConfig {
  return AiReviewConfig.parse({ version: 1 });
}
