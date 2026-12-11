// Apps from the round 1 independent review (test/fixtures/review) plus one more clean app of the
// builder's own (test/fixtures/apps/cleanE). Clean apps must have nothing above `low` in all 8 states;
// the reviewer's 10 planted bugs must all be found, with the fix pointing the right way.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { runCli, tmpDir, ROOT, PORTS, port } from './helpers.js';

const REVIEW = path.join(ROOT, 'test', 'fixtures', 'review');
const APPS = path.join(ROOT, 'test', 'fixtures', 'apps');

async function sweep(dir, extra = [], offset = 0) {
  const out = tmpDir();
  const r = await runCli(['run', '--serve', '.', '--port', String(await port(PORTS.review + offset)), '--out', out, '--json', ...extra], { cwd: dir });
  assert.ok([0, 1].includes(r.code), r.stderr);
  return { code: r.code, report: JSON.parse(r.stdout) };
}
const aboveLow = (report) => report.issues.filter((i) => i.severity !== 'low').map((i) => `${i.screen} [${i.state}] ${i.check}: ${i.message}`);

for (const [name, dir] of [
  ['reviewer clean app A (static mobile app, 7 routes)', path.join(REVIEW, 'cleanA')],
  ["builder's clean app E (RN-Web-shaped, 4 routes)", path.join(APPS, 'cleanE')],
  ['round 2 reviewer clean app F (static mobile app, 6 routes)', path.join(REVIEW, 'cleanF')],
  ["builder's clean app H (chat, onboarding pager, grouped settings, map overlays)", path.join(APPS, 'cleanH')],
]) {
  test(`no findings above low: ${name}, all 8 states`, async () => {
    const { code, report } = await sweep(dir, [], 0);
    assert.equal(report.states.length, 8);
    assert.deepEqual(aboveLow(report), []);
    assert.equal(code, 0);
  });
}

test("reviewer's planted bugs: all 10 found, each with the fix pointing the right way", async () => {
  const { code, report } = await sweep(path.join(REVIEW, 'bugsD'), [], 1);
  assert.equal(code, 1);
  const by = new Map();
  for (const i of report.issues) {
    const k = `${i.screen}|${i.check}|${i.key}`;
    if (!by.has(k)) by.set(k, { ...i, states: [] });
    by.get(k).states.push(i.state);
  }
  const all = [...by.values()];
  const find = (screen, check, re) => all.find((i) => i.screen === screen && i.check === check && re.test(i.message));
  const list = all.map((i) => `${i.screen} ${i.check}: ${i.message}`).join('\n');

  const sso = find('/', 'overflow', /"Continue with Apple ID" is cut off horizontally/); // 1
  assert.ok(sso && sso.states.every((s) => s.endsWith('/large-text')) && sso.states.length === 4, list);
  assert.match(sso.fix, /wrap|shrink/);
  const pill = find('/recipes', 'overlap', /"£3\.20"/); // 2
  assert.ok(pill && pill.states.every((s) => s.includes('/small/')), list);
  const header = find('/recipes', 'cutoff', /hidden under the header pinned to the top/); // 3
  assert.ok(header && header.states.length === 8);
  assert.match(header.fix, /top padding equal to the header's height \(64px\)/);
  const dark = all.filter((i) => i.check === 'contrast'); // 4
  assert.ok(dark.length >= 1 && dark.every((i) => i.severity === 'medium' && i.states.every((s) => s.startsWith('dark/'))), list);
  const join = all.filter((i) => i.screen === 'flow:join group' && i.check === 'flicker'); // 5
  assert.equal(join.length, 1, 'one flicker, not two mirror images');
  // The swap is seen as A→B→A or B→A→B depending on where the window starts; both are the same event.
  assert.match(join[0].message, /"You are a member" was replaced by "Join group"|"Join group" was replaced by "You are a member"/);
  const bio = find('flow:edit bio', 'revert', /"Weekend baker" was showing.*gone after .*\(reload\)/); // 6
  assert.ok(bio, list);
  assert.match(bio.fix, /Persist the new value/);
  const diet = find('flow:set diet', 'revert', /"Vegetarian" appeared after .*tap "Set vegetarian".*reverted/); // 7
  assert.ok(diet, list);
  assert.ok(!all.some((i) => i.screen === 'flow:set diet' && i.check === 'flicker'), 'the revert is not also called a flicker');
  const loop = find('flow:invite', 'dead-loop', /went to \/sent and was sent straight back to \/invite: a redirect loop/); // 8
  assert.ok(loop, list);
  assert.match(loop.fix, /redirect logic on \/sent/);
  assert.ok(!/did nothing/.test(loop.message));
  assert.ok(find('flow:vote', 'flow', /expected testID "tick-basil" to be hidden, but it is visible/)); // 9
  const crash = find('flow:join group', 'console-error', /Uncaught error: TypeError/); // 10
  assert.ok(crash && /thrown at http:\/\/127\.0\.0\.1:\d+\/group:\d+:\d+/.test(crash.fix), list);
  assert.ok(find('/group', 'tap-target', /"Close" is 26×26px/));
});

test("reviewer's bugs fixed by following screensweep's own suggestions: nothing left", async () => {
  const { code, report } = await sweep(path.join(REVIEW, 'bugsD-fixed'), [], 2);
  assert.deepEqual(report.issues.map((i) => `${i.screen} ${i.check}: ${i.message}`), []);
  assert.equal(code, 0);
});

test('expect does not match the tapped button: "Set vegetarian" cannot satisfy expect "Vegetarian"', async () => {
  // bio.html shows "Diet: Omnivore" again 1 s after the tap; the old substring matching passed the expect via the button.
  const cfg = path.join(tmpDir(), 'diet.json');
  fs.writeFileSync(
    cfg,
    JSON.stringify({
      routes: ['/bio'],
      states: ['light/small/default-text'],
      flows: [{ name: 'set diet', steps: [{ goto: '/bio' }, { tap: 'Set vegetarian' }, { expect: 'Vegetarian' }] }],
    }),
  );
  const { report } = await sweep(path.join(REVIEW, 'bugsD'), ['--config', cfg], 3);
  const flow = report.issues.filter((i) => i.screen === 'flow:set diet');
  assert.deepEqual(flow.map((i) => i.check), ['revert'], JSON.stringify(flow.map((i) => i.message)));
});

test('a skeleton that is not network-bound is waited for in every state (aria-busy)', async () => {
  const { report } = await sweep(path.join(REVIEW, 'skel'), [], 4);
  const states = report.issues.filter((i) => i.check === 'overflow' && /Bartholomew Featherstonehaugh/.test(i.message)).map((i) => i.state);
  assert.equal(states.length, 8, `found in ${states.join(', ')}`);
});

test('results do not depend on concurrency (1 vs 4)', async () => {
  const args = ['--routes', '/,/feed,/carousel', '--fail-on', 'none'];
  const a = await sweep(path.join(REVIEW, 'cleanA'), [...args, '--concurrency', '1'], 5);
  const b = await sweep(path.join(REVIEW, 'cleanA'), [...args, '--concurrency', '4'], 6);
  const fp = (r) => r.report.issues.map((i) => i.fingerprint).sort();
  assert.deepEqual(fp(a), fp(b));
  const s = await sweep(path.join(REVIEW, 'skel'), ['--concurrency', '4'], 7);
  assert.equal(s.report.issues.length, 8);
});

// Opt-in: built third-party apps from the review (too heavy to commit). Point the variables at their dist/ folders.
const MUI = process.env.SCREENSWEEP_REVIEW_MUI_DIST;
const EXPO_TABS = process.env.SCREENSWEEP_REVIEW_EXPO_TABS_DIST;
test('MUI 7 app (opt-in): nothing above low in all 8 states', { skip: !(MUI && fs.existsSync(MUI)) && 'set SCREENSWEEP_REVIEW_MUI_DIST' }, async () => {
  const { report } = await sweep(MUI, ['--routes', '/,/list,/inbox,/account'], 8);
  assert.deepEqual(aboveLow(report), []);
});
test('Expo SDK 58 tabs template, static export (opt-in): nothing above low in all 8 states', { skip: !(EXPO_TABS && fs.existsSync(EXPO_TABS)) && 'set SCREENSWEEP_REVIEW_EXPO_TABS_DIST' }, async () => {
  const { report } = await sweep(EXPO_TABS, ['--routes', '/,/two,/modal'], 9);
  assert.deepEqual(aboveLow(report), []);
});

test("round 2 reviewer's 12 planted bugs: all found with the fix pointing the right way", async () => {
  const { code, report } = await sweep(path.join(REVIEW, 'bugsG'), [], 10);
  assert.equal(code, 1);
  const by = new Map();
  for (const i of report.issues) {
    const k = `${i.screen}|${i.check}|${i.key}`;
    if (!by.has(k)) by.set(k, { ...i, states: [] });
    by.get(k).states.push(i.state);
  }
  const all = [...by.values()];
  const list = all.map((i) => `[${i.severity}] ${i.screen} ${i.check}: ${i.message}`).join('\n');
  const find = (screen, check, re) => all.find((i) => i.screen === screen && i.check === check && re.test(i.message));
  const need = (x, why) => assert.ok(x, `${why}\n${list}`);
  need(find('flow:save profile', 'flicker', /"Plan: Pro" was replaced by "Plan: Free"/), '1 flicker after save');
  // Caught while the expect is watched (disappeared …) or after the wait that follows it (is gone after …).
  const revert = find('flow:weekly digest', 'revert', /"Frequency: Weekly" was showing .*(disappeared \(|is gone after .*, about )\d\.\d s after .*tap "Save"/);
  need(revert, '2 revert, with timing relative to the action');
  assert.equal(revert.severity, 'high');
  assert.ok(!all.some((i) => i.screen === 'flow:weekly digest' && i.check === 'dead-loop'), 'N8: no dead loop for a revert');
  const pill = find('/tasks', 'overflow', /"In progress" is cut off horizontally/);
  need(pill && pill.states.every((st) => st.endsWith('/large-text')), '3 pill clipped only with large text');
  const due = find('/tasks', 'contrast', /"Due Fri 4 Dec"/);
  need(due && due.states.every((st) => st.startsWith('dark/')), '4 dark-only contrast');
  need(find('/feed', 'cutoff', /hidden under the header pinned to the top/), '5 card under the fixed header');
  need(find('flow:quiz', 'flow', /testID "tick" to be hidden, but it is visible/), '6 tick before answering');
  need(find('flow:onboarding', 'dead-loop', /Tapping "Get started" .*did nothing/), '7 button that does nothing');
  const loop = find('flow:checkout', 'dead-loop', /went to \/confirm → \/login and was sent straight back to \/checkout: a redirect loop/);
  need(loop, '8 redirect loop');
  assert.match(loop.fix, /start with \/confirm/, 'L1: the first hop is named first');
  need(find('/', 'flicker', /"You have 2 new matches", "Kim and Alex want to run with you" appeared for \d+ ms/), '9 content appears then disappears, one issue');
  need(find('/friends', 'content', /In dark mode this screen shows "Sam's friends" where light mode shows "Priya's friends"/), '10 wrong name in dark mode only');
  const sheet = find('/sheet', 'cutoff', /"Edit reminder" starts \d+px above the top/);
  need(sheet && sheet.states.every((st) => st.includes('/small/')), '11 sheet too tall on a small phone');
  assert.match(sheet.fix, /maxHeight/, 'L2: sheet fix');
  const both = find('/reminder', 'overlap', /"Snooze 10 min" and "Mark as done" overlap \(17×44px\)/);
  need(both && both.states.every((st) => st.includes('/small/')) && both.severity === 'high', '12 buttons overlapping on a small phone (N7)');
});

test('round 2 repro pages: open dropdown menu and footnote links are clean (N2, N3)', async () => {
  const { report } = await sweep(path.join(REVIEW, 'repro2'), ['--routes', '/dropdown,/footnote', '--fail-on', 'low'], 11);
  assert.deepEqual(report.issues.map((i) => `${i.screen} ${i.check}: ${i.message}`), []);
});

test('N6: a shadcn-style skeleton (data-slot="skeleton", animate-pulse) is waited for in every state', async () => {
  const cfg = path.join(tmpDir(), 'reminder3.json');
  fs.writeFileSync(cfg, JSON.stringify({ routes: ['/reminder3'], states: ['default-text', 'small'] }));
  const { report } = await sweep(path.join(REVIEW, 'bugsG'), ['--config', cfg], 12);
  const states = report.issues.filter((i) => i.screen === '/reminder3' && i.check === 'overlap').map((i) => i.state);
  assert.deepEqual(states.sort(), ['dark/small/default-text', 'light/small/default-text']);
});

const SHAD = process.env.SCREENSWEEP_REVIEW_SHAD_DIST;
const DRAWER = process.env.SCREENSWEEP_REVIEW_EXPO_DRAWER;
test('shadcn/Radix app (opt-in): nothing above low in all 8 states', { skip: !(SHAD && fs.existsSync(SHAD)) && 'set SCREENSWEEP_REVIEW_SHAD_DIST' }, async () => {
  const { report } = await sweep(SHAD, ['--routes', '/,/customers,/alerts,/wallet,/settings'], 13);
  assert.deepEqual(aboveLow(report), []);
});
test('Expo drawer + stack app with flows (opt-in): nothing above low, no list→detail flicker (N4)', { skip: !(DRAWER && fs.existsSync(DRAWER)) && 'set SCREENSWEEP_REVIEW_EXPO_DRAWER (project folder with dist/ and flows.config.json)' }, async () => {
  const out = tmpDir();
  const r = await runCli(['run', '--serve', 'dist', '--config', 'flows.config.json', '--port', String(await port(PORTS.review + 14)), '--out', out, '--json'], { cwd: DRAWER });
  const report = JSON.parse(r.stdout);
  assert.deepEqual(aboveLow(report), []);
  assert.ok(report.issues.some((i) => /51×31 system switch/.test(i.message) && i.severity === 'low'), 'N9: RN Web Switch is low');
});
