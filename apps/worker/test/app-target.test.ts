import { describe, expect, it } from 'vitest';
import { defaultConfig, type AiReviewConfig } from '@air/shared';
import { prepareAppTarget, type JobDeps } from '../src/jobs.ts';

// The refusals happen before any checkout, so no database or git is needed.
type Args = Parameters<typeof prepareAppTarget>;
const run = { headSha: 'abc' } as unknown as Args[1];
const repo = (trusted: boolean) => ({ trusted }) as unknown as Args[2];
const deps = (allowAppTargets: boolean) => ({ allowAppTargets }) as unknown as JobDeps;
const config = (target: Partial<AiReviewConfig['target']>): AiReviewConfig => {
  const c = defaultConfig();
  c.target = { ...c.target, ...target };
  return c;
};
const noCheckout = () => undefined;

describe('app targets (Phase 10)', () => {
  it('does nothing for web runs', async () => {
    expect(await prepareAppTarget(deps(false), run, repo(false), config({}), null, noCheckout)).toEqual({});
  });

  it('is refused when the server disables app targets', async () => {
    await expect(
      prepareAppTarget(
        deps(false),
        run,
        repo(true),
        config({ platform: 'android', appId: 'x.y' }),
        null,
        noCheckout,
      ),
    ).rejects.toThrow(/ALLOW_APP_TARGETS/);
  });

  it('builds only for trusted repositories (the build command is repository code)', async () => {
    await expect(
      prepareAppTarget(
        deps(true),
        run,
        repo(false),
        config({ platform: 'android', build: 'make', app: 'a.apk' }),
        null,
        noCheckout,
      ),
    ).rejects.toThrow(/trusted/);
  });

  it('accepts an absolute app path only from a trusted repository', async () => {
    const t = config({ platform: 'macos', app: '/Applications/Calculator.app' });
    await expect(prepareAppTarget(deps(true), run, repo(false), t, null, noCheckout)).rejects.toThrow(
      /absolute/,
    );
    expect(await prepareAppTarget(deps(true), run, repo(true), t, null, noCheckout)).toEqual({
      appPath: '/Applications/Calculator.app',
    });
  });

  it('runs an installed app by id without a checkout', async () => {
    expect(
      await prepareAppTarget(
        deps(true),
        run,
        repo(false),
        config({ platform: 'ios', appId: 'com.apple.Preferences' }),
        null,
        noCheckout,
      ),
    ).toEqual({});
  });
});
