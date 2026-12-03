// End-to-end: the real CLI binary against the bundled demo app (planted bugs) and its fixed version.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { runCli, tmpDir, PORTS, port } from './helpers.js';

const distinct = (issues) => {
  const m = new Map();
  for (const i of issues) {
    const k = `${i.screen}|${i.check}|${i.key}`;
    if (!m.has(k)) m.set(k, { ...i, states: [] });
    m.get(k).states.push(i.state);
  }
  return [...m.values()];
};

test('demo: finds every planted bug, in the right states, with a readable report', async () => {
  const cwd = tmpDir();
  const r = await runCli(['demo', '--port', String(await port(PORTS.e2e))], { cwd });
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /^screensweep 0\.1\.0: checked \d+ screen×state combinations \(6 routes × 8 states, plus 3 flows\)/);
  assert.match(r.stdout, /Report: screensweep-demo\/report\.md/);
  assert.match(r.stdout, /"screensweep run" would exit 1 here \(\d+ new issues at high or above\); the demo itself exits 0\./);
  assert.ok(!r.stdout.includes('\x1b['), 'no colour codes when piped');
  const report = JSON.parse(fs.readFileSync(path.join(cwd, 'screensweep-demo', 'report.json'), 'utf8'));
  const md = fs.readFileSync(path.join(cwd, 'screensweep-demo', 'report.md'), 'utf8');
  const issues = distinct(report.issues);
  const find = (screen, check, re) => issues.find((i) => i.screen === screen && i.check === check && re.test(i.message));
  const all8 = (i) => i && i.states.length === 8;

  const name = find('/profile', 'overflow', /"Alexandra Montgomery-Smith" is cut off horizontally/);
  assert.ok(all8(name), 'clipped name in all states');
  assert.ok(all8(find('/profile', 'overlap', /"Alexandra Montgomery-Smith" and "PRO" overlap/)));
  const stats = find('/profile', 'overflow', /41px past the right edge of the 375px-wide screen/);
  assert.deepEqual(stats.states.sort(), ['dark/small/default-text', 'dark/small/large-text', 'light/small/default-text', 'light/small/large-text'], 'stats row only overflows small phones');
  const pill = find('/settings', 'overflow', /"Notifications paused today" is cut off vertically/);
  assert.ok(pill.states.every((s) => s.endsWith('/large-text')) && pill.states.length === 4, 'pill only clips with large text');
  assert.ok(all8(find('/settings', 'cutoff', /hidden under the header pinned to the top/)));
  const hint = find('/settings', 'contrast', /#3a3a3a on #121212/);
  assert.ok(hint.states.every((s) => s.startsWith('dark/')) && hint.states.length === 4, 'hint contrast only in dark mode');
  const synced = find('/', 'contrast', /"Last synced 2 min ago" has contrast 1\.74:1/);
  assert.ok(synced.states.every((s) => s.startsWith('light/')) && synced.states.length === 4, 'synced contrast only in light mode');
  assert.ok(all8(find('/', 'tap-target', /"Dismiss tip" is 20×20px/)));
  assert.ok(all8(find('/', 'console-error', /Failed to load avatar for user 42/)));
  assert.ok(find('/', 'flicker', /"Your streak: 5 days" appeared for \d+ ms and then disappeared/));
  assert.ok(find('/friends', 'flicker', /"You \+ Sam" was replaced by "Invite Sam" for \d+ ms, then came back/));
  assert.ok(find('flow:answer quiz', 'flow', /expected testID "answer-tick" to be hidden, but it is visible/));
  assert.ok(find('flow:save display name', 'revert', /"Sam Taylor" appeared after .*step 3 \(tap "Save"\).*reverted.*still missing at .*step 6/));
  assert.ok(find('flow:invite a friend', 'dead-loop', /after .*step 4 \(tap "Send invite"\) the app is back on the same screen as .*step 2 \(\/invite\)/));

  // Every check id in the spec's demo list fired at least once.
  for (const c of ['overflow', 'overlap', 'cutoff', 'tap-target', 'contrast', 'console-error', 'flicker', 'revert', 'dead-loop', 'flow']) {
    assert.ok(report.issues.some((i) => i.check === c), `check ${c} fired`);
  }
  // And nothing unplanned.
  // Severity discipline: high only for near-certain breakage; heuristics at most medium.
  const sev = (screen, check) => issues.find((i) => i.screen === screen && i.check === check).severity;
  assert.equal(sev('/profile', 'overflow'), 'high');
  assert.equal(sev('/profile', 'overlap'), 'medium');
  assert.equal(sev('/settings', 'cutoff'), 'medium');
  assert.equal(sev('/friends', 'flicker'), 'medium');
  assert.equal(sev('flow:save display name', 'revert'), 'high');
  assert.equal(sev('flow:answer quiz', 'flow'), 'high');
  assert.equal(sev('/', 'console-error'), 'high');
  assert.equal(issues.length, 14, issues.map((i) => `${i.screen} ${i.check}: ${i.message}`).join('\n'));
  // report.md: grouped by screen, then states, with fixes and crops.
  assert.match(md, /## \/profile\n\n### All 8 states/);
  assert.match(md, /### dark\/small\/default-text, dark\/small\/large-text, dark\/large\/default-text, dark\/large\/large-text/);
  assert.match(md, /Suggested fix: /);
  const crop = report.issues.find((i) => i.check === 'overlap').crop;
  assert.ok(fs.existsSync(crop));
  assert.match(md, /Screenshot: shots\/\d{3}-profile-/);
  assert.equal(report.summary.exitCode, 1);
  const profile = report.screens.find((x) => x.screen === '/profile' && x.state === 'dark/large/default-text');
  assert.ok(profile.visibleText.includes('Alexandra Montgomery-Smith') && profile.visibleText.includes('PRO'));
});

test('demo --fixed: the same app with the bugs fixed reports nothing', async () => {
  const cwd = tmpDir();
  const r = await runCli(['demo', '--fixed', '--json', '--port', String(await port(PORTS.e2e + 1))], { cwd });
  assert.equal(r.code, 0, r.stderr);
  const report = JSON.parse(r.stdout);
  assert.deepEqual(report.issues.map((i) => `${i.screen} [${i.state}] ${i.check}: ${i.message}`), []);
  assert.equal(report.summary.screensChecked >= 48, true);
  assert.equal(report.flows.length, 3);
});

test('baseline: visual diff catches a changed screen, stays quiet on an unchanged one, and known issues stop failing', async () => {
  const cwd = tmpDir();
  const out = 'sweep-out';
  const common = ['--out', out, '--states', 'light/small/default-text', '--json'];
  // 1. Sweep the fixed demo and accept it as the baseline.
  let r = await runCli(['demo', '--fixed', ...common, '--port', String(await port(PORTS.e2e + 2))], { cwd });
  assert.equal(r.code, 0, r.stderr);
  r = await runCli(['baseline', '--out', out], { cwd });
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /Baseline saved to sweep-out\/baseline: \d+ screenshots and 0 known issues/);
  const baseFiles = fs.readdirSync(path.join(cwd, out, 'baseline'));
  assert.ok(baseFiles.includes('profile__light-small-default-text.png'));
  // 2. Same app again: no visual differences.
  r = await runCli(['demo', '--fixed', ...common, '--port', String(await port(PORTS.e2e + 3))], { cwd });
  assert.deepEqual(JSON.parse(r.stdout).issues.filter((i) => i.check === 'visual-diff'), []);
  // 3. The buggy version: changed screens are flagged with a diff image, unchanged ones are not.
  r = await runCli(['demo', ...common, '--port', String(await port(PORTS.e2e + 4))], { cwd });
  const report = JSON.parse(r.stdout);
  const vd = report.issues.filter((i) => i.check === 'visual-diff');
  assert.ok(vd.some((i) => i.screen === '/profile'), 'profile changed');
  assert.ok(!vd.some((i) => i.screen === '/invite'), 'invite screen is identical in both versions');
  for (const i of vd) assert.ok(fs.existsSync(i.diff) || /size changed/.test(i.message));
  // 4. Accepting again needs --force (dry run first), then known issues no longer fail the run.
  r = await runCli(['baseline', '--out', out], { cwd });
  assert.equal(r.code, 0);
  assert.match(r.stdout, /Dry run: a baseline already exists.*\n.*would replace \d+ screenshots?, add \d+, and mark \d+ issues? as known\.\nNothing was written/);
  const before = fs.readFileSync(path.join(cwd, out, 'baseline', 'issues.json'), 'utf8');
  assert.equal(JSON.parse(before).issues.length, 0, 'dry run left the baseline alone');
  r = await runCli(['baseline', '--force', '--out', out], { cwd });
  assert.match(r.stdout, /Baseline saved/);
  r = await runCli(['demo', ...common, '--port', String(await port(PORTS.e2e + 5))], { cwd });
  const again = JSON.parse(r.stdout);
  assert.equal(again.summary.new, 0, again.issues.filter((i) => i.isNew).map((i) => i.message).join('\n'));
  assert.ok(again.summary.known > 0);
  assert.equal(again.summary.exitCode, 0);
  // 5. `report` re-prints and mirrors the exit code.
  r = await runCli(['report', '--out', out], { cwd });
  assert.equal(r.code, 0);
  assert.match(r.stdout, /^# screensweep report/);
});
