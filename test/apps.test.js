// The round 9 reviewer's apps (test/fixtures/review9, invented data; in these copies each toast stays 30 s
// instead of 4 to 5 s, so no step races a toast on a busy machine, and the fonts are generic). Four correct apps
// and a fixed copy of the planted-bug app must pass every flow with no high or medium issue; the planted-bug app
// must have its exact-check bugs found as issues and the rest surfaced as notes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { runCli, tmpDir, ROOT, PORTS, port } from './helpers.js';

const DIR = path.join(ROOT, 'test', 'fixtures', 'review9');
const STATES = 'light/small/default-text,dark/small/large-text';

async function sweep(app, cfg = app) {
  const r = await runCli(['run', '--serve', path.join(DIR, app), '--config', path.join(DIR, `${cfg}.config.json`), '--port', String(await port(PORTS.apps)), '--out', tmpDir(), '--states', STATES, '--fail-on', 'medium', '--json'], { cwd: tmpDir(), timeout: 600000 });
  assert.equal(r.stderr, '', app);
  return { code: r.code, report: JSON.parse(r.stdout) };
}

for (const [app, cfg] of [['kestrel'], ['marlpit'], ['tidewell'], ['brackenly'], ['bugs9-fixed', 'bugs9']]) {
  test(`correct app ${app}: every flow step passes and no exact check is high or medium`, async () => {
    const { code, report } = await sweep(app, cfg);
    const bad = report.issues.filter((i) => i.severity !== 'low' || i.check === 'flow');
    assert.deepEqual(bad.map((i) => `${i.screen} [${i.state}] ${i.check}: ${i.message}`), []);
    assert.equal(code, 0);
  });
}

test('planted-bug app: exact bugs are issues, the bugs that need judging are notes', async () => {
  const { code, report } = await sweep('bugs9');
  assert.equal(code, 1);
  const issue = (screen, check, re) => report.issues.some((i) => i.screen === screen && i.check === check && re.test(i.message));
  // Exact checks.
  assert.ok(issue('flow:B3 chat search', 'flow', /expect "Search this chat" visible\) failed: .*a person cannot see it/), 'B3: search panel above a list scrolled to its end never opens');
  assert.ok(issue('flow:B4-6 basket remove undo step 2', 'contrast', /^Text "Removed Bean poles" has contrast 1\.\d\d:1/), 'B4: unreadable toast');
  assert.ok(issue('flow:B4-6 basket remove undo', 'console-error', /Failed to sync basket removal/), 'B5: console.error');
  assert.ok(issue('flow:B4-6 basket remove undo step 2', 'overflow', /^Text "Basket changed: .* is cut off vertically/), 'B6: clipped banner');
  assert.ok(issue('flow:B8 note undo', 'flow', /expect "Kit list" visible\) failed/), 'B8: Undo does nothing');
  assert.equal(report.issues.filter((i) => i.screen === '/picks' && i.check === 'overflow' && i.severity === 'high').length >= 2, true, 'B10: slide titles cut inside each slide');
  assert.ok(issue('flow:B11 breakfast', 'flow', /expect "Breakfast" visible\) failed/), 'B11: centred chips cut off on the left');
  // Notes.
  const note = (screen, kinds, re) => report.notes.some((n) => n.screen.startsWith(screen) && kinds.includes(n.kind) && re.test(`${n.observed} ${n.text ?? ''}`));
  assert.ok(note('flow:B1 nickname', ['revert'], /"Nickname: Bo".*"Nickname: Al"/), 'B1: reverted while "Saved" shows');
  assert.ok(note('flow:B2 digest', ['revert'], /"Weekly digest: on".*"Weekly digest: off"/), 'B2');
  assert.ok(note('flow:B7 archive undo', ['flicker', 'revert'], /Inbox empty/), 'B7: empty state for a moment');
  assert.ok(note('flow:B9 monthly', ['clipped'], /March: 51 km/), 'B9: grid cut on a tab page');
  assert.ok(note('/select', ['sticky'], /^The sticky element "Delete 0 selected"/), 'B12: selection bar never slides up');
  assert.ok(note('flow:B14 rsvp', ['revert'], /"13 going".*"12 going"/), 'B14: silent rollback');
});
