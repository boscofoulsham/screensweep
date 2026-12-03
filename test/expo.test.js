// Opt-in integration test against a real Expo Router web export.
// Set SCREENSWEEP_EXPO_APP to an Expo project folder that has been exported with
// `npx expo export --platform web` (so <app>/dist exists). Skipped otherwise, because installing
// Expo takes minutes and hundreds of MB; see the README's Limits section.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { runCli, tmpDir, PORTS, port } from './helpers.js';

const APP = process.env.SCREENSWEEP_EXPO_APP;
const ready = APP && fs.existsSync(path.join(APP, 'dist', 'index.html'));

test('real Expo Router web export: routes discovered from src/app, no false positives in the noisy checks', { skip: !ready && 'set SCREENSWEEP_EXPO_APP to an exported Expo project' }, async () => {
  const out = tmpDir();
  const r = await runCli(['run', '--serve', 'dist', '--port', String(await port(PORTS.expo)), '--out', out, '--json'], { cwd: APP });
  assert.ok([0, 1].includes(r.code), r.stderr);
  const report = JSON.parse(r.stdout);
  assert.ok(report.routes.includes('/'));
  assert.equal(report.summary.screensChecked >= report.routes.length * 8, true);
  const noisy = report.issues.filter((i) => ['console-error', 'overlap', 'contrast', 'flicker', 'cutoff'].includes(i.check));
  assert.deepEqual(noisy.map((i) => `${i.screen} [${i.state}] ${i.check}: ${i.message}`), []);
});
