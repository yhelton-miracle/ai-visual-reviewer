import { LiveView } from '../browser/live.ts';
import type { BrowserSession } from '../browser/session.ts';
import type { RunController } from './controller.ts';
import { HubClient } from './hub-client.ts';

/**
 * Connects a run to the orchestrator hub: state/frames out, commands in, screencast only while watched,
 * takeover input replayed via CDP. Call from `executeRun`'s `onController`.
 */
export async function wireLive(
  ctl: RunController,
  session: BrowserSession,
  hubOpts: { orchestratorUrl: string; token: string; log?: (m: string) => void },
): Promise<{ hub: HubClient; dispose: () => Promise<void> }> {
  const hub = new HubClient({ ...hubOpts, runId: ctl.runId });
  ctl.addSink(hub);
  const live = new LiveView(session, {
    frame: (jpeg) => ctl.frame(jpeg),
    meta: (m) => ctl.setFrameMeta(m),
  });
  hub.onViewers = (n) => live.setWatching(n > 0);
  ctl.inputHandler = (msg) => live.input(msg);
  ctl.onTakeoverEnded = () => session.current?.refs.invalidate();
  await hub.connect(ctl);
  return {
    hub,
    dispose: async () => {
      await live.dispose();
      hub.close();
    },
  };
}
