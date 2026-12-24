// Dev smoke test for Phase 10 app sessions: node src/dev-app-smoke.ts <platform> <appPath|-> [appId] [device]
import { writeFile } from 'node:fs/promises';
import { AppSession } from './device/app-session.ts';

const [platform, appPath, appId, device] = process.argv.slice(2) as [
  'android' | 'ios' | 'macos',
  string,
  string?,
  string?,
];
const s = new AppSession({
  target: {
    platform,
    ...(appPath && appPath !== '-' ? { appPath } : {}),
    ...(appId ? { appId } : {}),
    ...(device ? { device } : {}),
    reversePorts: platform === 'android' ? [80] : [],
    resetBetweenScenarios: false,
  },
  logs: { console: (l, t) => console.log(`[${l}] ${t.slice(0, 200)}`), system: (m) => console.log(`· ${m}`) },
});
try {
  await s.start();
  const surface = await s.newScenario('smoke');
  await new Promise((r) => setTimeout(r, Number(process.env.SMOKE_WAIT ?? 4000)));
  console.log(await surface.snapshot());
  // SMOKE_FILL=<ref>: type into that field, to check element lookup.
  if (process.env.SMOKE_FILL) {
    const el = surface.element(process.env.SMOKE_FILL);
    console.log('locator', await surface.locatorFor(el));
    await surface.perform({ tool: 'fill', el, value: 'smoke@example.test', secret: false });
    console.log(await surface.snapshot());
  }
  const shot = await surface.screenshot();
  if (shot) await writeFile(process.env.SMOKE_SHOT ?? 'smoke.jpg', shot);
  console.log('screenshot bytes', shot?.length);
  console.log(await s.closeScenario(surface));
} finally {
  await s.close();
}
