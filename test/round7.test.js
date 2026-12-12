// Regressions from the round 7 independent review (fixtures in test/fixtures/round7, invented content).
// H1: a plain expect accepts text that a horizontal scroll view can bring into view.
// H2: text in a closed sheet parked off the screen is not visible, even with a scrolling list inside it.
// H3: a passing expect does not hold the flow up (a toast's Undo is still there to tap); reverts are still caught.
// L1: a sticky bar at the bottom of a scroll view is not a header. L2: the window after a tap is timed from the tap.
// L3: a negative margin on the covering element is named. L5: a grid made too wide is not a carousel.
// L7: a flow screen whose layout moved but whose on-screen text did not is checked.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { runCli, tmpDir, ROOT, PORTS, port } from './helpers.js';

const DIR = path.join(ROOT, 'test', 'fixtures', 'round7');
const ALL = 8;

let report;
async function sweepFixtures() {
  if (report) return report;
  const r = await runCli(['run', '--config', path.join(DIR, 'round7.config.json'), '--serve', DIR, '--port', String(await port(PORTS.round7)), '--out', tmpDir(), '--json', '--fail-on', 'none']);
  assert.equal(r.code, 0, r.stderr);
  report = JSON.parse(r.stdout);
  return report;
}
const lines = (issues) => issues.map((i) => `[${i.severity}] ${i.screen} [${i.state}] ${i.check}: ${i.message}`).join('\n');
const on = (r, screen) => r.issues.filter((i) => i.screen === screen);
const aboveLow = (list) => list.filter((i) => i.severity !== 'low');

test('H1: an expect for text off to the side in a horizontal scroll view passes; in a row that cannot scroll, it fails', async () => {
  const r = await sweepFixtures();
  assert.equal(lines(on(r, 'flow:tide row')), '');
  const [i, ...rest] = on(r, 'flow:clipped row');
  assert.equal(rest.length, 0, lines(on(r, 'flow:clipped row')));
  assert.match(i.message, /expected "Low Thu 20:41" to be visible, but it never appeared .*it is in the page but not on the screen/);
});

test('H2: a closed sheet with a scrolling list is not visible (fixed or absolute); a sheet that never opens fails the expect', async () => {
  const r = await sweepFixtures();
  assert.equal(lines(on(r, 'flow:filters')), '');
  assert.equal(lines(on(r, 'flow:filters absolute')), '');
  const [i, ...rest] = on(r, 'flow:filters stuck');
  assert.equal(rest.length, 0, lines(on(r, 'flow:filters stuck')));
  assert.equal(i.severity, 'high');
  assert.match(i.message, /expected "Distance" to be visible, but it never appeared .*in the page but not on the screen/);
  assert.equal(lines(aboveLow([...on(r, '/filters'), ...on(r, '/filters-abs')])), '');
});

test('H3: save, expect the row, tap Undo before the toast goes passes; a value that reverts after its expect passed is still caught', async () => {
  const r = await sweepFixtures();
  assert.equal(lines(on(r, 'flow:undo')), '');
  // With a 3 s burst the gap is clear: the tap lands about 3 s after the toast shows, not 6 s (the toast stays 5 s).
  const long = await runCli(['run', '--config', path.join(DIR, 'undo.config.json'), '--serve', DIR, '--port', String(await port(PORTS.round7 + 9)), '--out', tmpDir(), '--json', '--fail-on', 'none', '--states', 'light/small/default-text']);
  assert.equal(long.code, 0, long.stderr);
  assert.equal(lines(JSON.parse(long.stdout).issues), '');
  const star = on(r, 'flow:star');
  assert.equal(star.length, 1, lines(star));
  assert.equal(star[0].check, 'revert');
  assert.match(star[0].message, /^"Starred" was showing at flow "star" step 3, but disappeared/);
});

test('L1: a sticky call-to-action bar at the bottom of a scroll view is fine; L3: negative margins on the cover are named', async () => {
  const r = await sweepFixtures();
  assert.equal(lines(on(r, '/course')), '');
  const g = on(r, '/guide');
  assert.equal(g.length, ALL, lines(g));
  assert.ok(g.every((i) => i.check === 'cutoff' && i.severity === 'medium' && /"Acclimatise slowly" is hidden under the sticky header .*"Cold water guide"/.test(i.message)), lines(g));
  assert.match(g[0].fix, /^Remove the negative bottom margin \(marginBottom: -44px\) on the sticky header, .*"Cold water guide"/);
  const c = on(r, '/coupon');
  assert.equal(c.length, ALL, lines(c));
  assert.ok(c.every((i) => i.check === 'overlap' && i.severity === 'high' && /^"Apply coupon" is completely covered by "Spring offer/.test(i.message)), lines(c));
  assert.match(c[0].fix, /^Remove the negative top margin \(marginTop: -72px\) on .*: it pulls it over the button "Apply coupon"/);
});

test('L2: a 300 ms swap after a tap that took long to land (the button was still moving) is found, timed from the tap', async () => {
  const r = await sweepFixtures();
  const list = on(r, 'flow:slow refresh');
  assert.equal(list.length, 1, lines(r.issues.filter((i) => i.screen.startsWith('flow:slow'))));
  assert.equal(list[0].check, 'flicker');
  assert.equal(list[0].severity, 'medium');
  assert.match(list[0].message, /"4 new messages" was replaced by "No new messages" for \d+ ms, then came back/);
});

test('L5: a grid made too wide by a tap is reported on the flow screen; a one-row slider track is not', async () => {
  const r = await sweepFixtures();
  const list = on(r, 'flow:grid view step 2');
  assert.ok(list.some((i) => i.check === 'overflow' && i.severity === 'high' && /"Lantern Point" is cut off horizontally/.test(i.message)), lines(list));
  assert.equal(lines(on(r, '/grid')), '');
});

test('L7: a tap that only moves things (the same text on the screen) gets its flow screen checked', async () => {
  const r = await sweepFixtures();
  assert.equal(lines(on(r, '/cards')), '');
  const list = on(r, 'flow:wide cards step 2');
  assert.ok(list.some((i) => i.check === 'overflow' && i.severity === 'high' && /past the right edge/.test(i.message)), lines(r.issues.filter((i) => i.screen.startsWith('flow:wide'))));
});

test('L6: a sheet with drag signs (gorhom-shaped) running off the screen is not reported; the same panel without them is low', async () => {
  const r = await sweepFixtures();
  assert.equal(lines(on(r, '/sheet-gorhom').filter((i) => i.check === 'cutoff')), '');
  const plain = on(r, '/sheet-plain').filter((i) => i.check === 'cutoff');
  assert.ok(plain.length >= 4, lines(on(r, '/sheet-plain'))); // the small phone at least; the large one may fit it
  assert.ok(plain.every((i) => i.severity === 'low' && /is below the bottom of the \d+px-high screen/.test(i.message)), lines(plain));
  assert.match(plain[0].fix, /^Check that .* can be expanded/);
});

// ---- The round 7 reviewer's apps (test/fixtures/review7) ----
const REVIEW7 = path.join(ROOT, 'test', 'fixtures', 'review7');
async function sweepApp(name, offset, args = []) {
  const r = await runCli(['run', '--serve', '.', '--port', String(await port(PORTS.round7 + offset)), '--out', tmpDir(), '--json', ...args], { cwd: path.join(REVIEW7, name) });
  assert.ok([0, 1].includes(r.code), r.stderr);
  return { code: r.code, report: JSON.parse(r.stdout) };
}

test('reviewer probe: horizontal row expects pass (H1), the closed sheet is hidden and the stuck one fails (H2)', async () => {
  const { report: rep } = await sweepApp('probe7', 1, ['--states', 'light/small/default-text']);
  assert.equal(rep.flows.length, 4);
  const list = aboveLow(rep.issues);
  assert.equal(list.length, 1, lines(list));
  assert.equal(list[0].screen, 'flow:stuck sheet');
  assert.match(list[0].message, /expected "Distance" to be visible, but it never appeared/);
});

test('reviewer apps tidepool, kettle and fernly: nothing above low, every flow passes (H1, L1)', async () => {
  for (const [name, offset] of [['tidepool', 2], ['kettle', 3], ['fernly', 4]]) {
    const { report: rep } = await sweepApp(name, offset);
    assert.equal(lines(aboveLow(rep.issues)), '', name);
  }
});

// Round 8 review, H1: at concurrency 4 on a busy machine, the 4 s toast could go before the tap. The tap now
// comes straight after the expect, with no screen check in between (the report says so in a note) and the
// other jobs holding back; the copy whose toast stays 30 s keeps this test independent of the machine's load.
test('reviewer app ledgerly: save, expect, tap Undo straight away at concurrency 4, no screen check in between (H3)', async () => {
  const { report: rep } = await sweepApp('ledgerly-long', 5, ['--concurrency', '4']);
  assert.equal(lines(aboveLow(rep.issues)), '');
  assert.ok(rep.notes.some((n) => /^flow:undo add \[light\/small\/default-text\] steps 4 to 5 were not checked for layout, so that "Undo"/.test(n)), rep.notes.join('\n'));
  const undo = await sweepApp('ledgerly', 6, ['--config', 'undo.config.json', '--states', 'light/small/default-text']);
  assert.equal(lines(undo.report.issues.filter((i) => i.check !== 'tap-target')), '');
});

test("round 7 reviewer's planted bugs: all 15 that count found (B6 included, B2 and B14 naming the margin); the fixed copy is clean", async () => {
  const { code, report: rep } = await sweepApp('bugs7', 7);
  assert.equal(code, 1);
  const by = new Map();
  for (const i of rep.issues) {
    const k = `${i.screen}|${i.check}|${i.key}`;
    if (!by.has(k)) by.set(k, { ...i, states: [] });
    by.get(k).states.push(i.state);
  }
  const all = [...by.values()];
  const list = all.map((i) => `[${i.severity}] ${i.screen} ${i.check}: ${i.message} [${i.states.join(' ')}]`).join('\n');
  const find = (screen, check, re) => all.find((i) => i.screen === screen && i.check === check && re.test(i.message));
  const need = (x, why) => assert.ok(x, `${why}\n${list}`);
  const b2 = find('/article', 'cutoff', /hidden under the sticky header/);
  need(b2, 'B2 heading under the sticky header');
  assert.match(b2.fix, /negative bottom margin \(marginBottom: -44px\)/);
  need(find('flow:copy code', 'flow', /in the page but not on the screen/), 'B3 toast above the screen');
  need(find('/profile', 'overlap', /"Follow" is completely covered by "Verified"/), 'B4 pill over Follow');
  need(find('/account', 'overlap', /"Save changes" is completely covered/), 'B5 banner over Save');
  need(find('flow:grid view step 2', 'overflow', /"Lantern Point" is cut off horizontally/), 'B6 grid too wide');
  need(find('/events', 'overflow', /cut off vertically/), 'B7 fixed-height block');
  need(find('flow:load more', 'flow', /changed nothing on the screen/), 'B8 dead Load more');
  need(find('flow:mute', 'revert', /"Muted"/), 'B9 revert');
  need(find('/share', 'overflow', /past the right edge/), 'B10 share row');
  need(find('flow:setup', 'dead-loop', /Flow loops/), 'B11 setup loop');
  const b12 = find('flow:refresh inbox', 'flicker', /"4 new messages" was replaced by "No new messages"/);
  need(b12, 'B12 refresh flicker');
  assert.equal(b12.severity, 'medium');
  need(find('/booking', 'cutoff', /"Confirm booking" .*below the bottom/), 'B13 booking sheet');
  const b14 = find('/coupon', 'overlap', /"Apply coupon" is completely covered/);
  need(b14, 'B14 promo over Apply coupon');
  assert.match(b14.fix, /negative top margin \(marginTop: -72px\)/);
  need(find('flow:save address', 'flow', /in the page but not on the screen/), 'B15 toast past the right edge');
  need(all.find((i) => i.screen === 'flow:compact view step 2' && i.check === 'overflow'), 'B16 compact rows');

  const fixed = await sweepApp('bugs7-fixed', 8);
  assert.equal(lines(fixed.report.issues), '');
  assert.equal(fixed.code, 0);
});
