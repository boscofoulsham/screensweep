// Regressions from the round 8 independent review (fixtures in test/fixtures/round8, invented content).
// H1: an Undo in a toast is tapped straight after the expect: no screen check in between (a note says so).
// H2: an exact text match a horizontal strip can scroll to beats a partial match on the screen.
// H3: content moved above the start of a scroll view that is at its start (sticky or absolute) is not visible.
// H4: a slider with two rows of slides (a grid flowing by column) is a carousel, not clipped text.
// H5: an optimistic update rolled back with an error message is a low note; without a message, a high revert.
// L1: a closed fixed sheet in a page that scrolls is not visible (the page scrolling does not move it).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { runCli, tmpDir, ROOT, PORTS, port } from './helpers.js';

const DIR = path.join(ROOT, 'test', 'fixtures', 'round8');

let report;
async function sweepFixtures() {
  if (report) return report;
  const r = await runCli(['run', '--config', path.join(DIR, 'round8.config.json'), '--serve', DIR, '--port', String(await port(PORTS.round8)), '--out', tmpDir(), '--json', '--fail-on', 'none', '--concurrency', '4']);
  assert.equal(r.code, 0, r.stderr);
  report = JSON.parse(r.stdout);
  return report;
}
const lines = (issues) => issues.map((i) => `[${i.severity}] ${i.screen} [${i.state}] ${i.check}: ${i.message}`).join('\n');
const on = (r, screen) => r.issues.filter((i) => i.screen === screen);
const aboveLow = (list) => list.filter((i) => i.severity !== 'low');

test('H1: Undo in a toast is tapped straight after the expect, with no screen check in between (a note says so)', async () => {
  const r = await sweepFixtures();
  assert.equal(lines(on(r, 'flow:undo')), '');
  assert.ok(r.notes.some((n) => /^flow:undo \[light\/small\/default-text\] steps 2 to 3 were not checked for layout, so that "Undo" in a toast/.test(n)), r.notes.join('\n'));
  const shots = r.screens.map((s) => s.screen).filter((s) => s.startsWith('flow:undo'));
  assert.ok(!shots.includes('flow:undo step 2') && !shots.includes('flow:undo step 3'), shots.join(', '));
  // The page wrote how long after the toast appeared Undo was pressed; the screen after the tap is checked again.
  const after = r.screens.find((s) => s.visibleText.some((t) => /^undo after \d+ ms$/.test(t)));
  assert.ok(after, shots.join(', '));
});

test('H2: tapping "All" after the strip scrolled sideways taps the exact chip, not the "Wall" tab', async () => {
  const r = await sweepFixtures();
  assert.equal(lines(on(r, 'flow:strip')), '');
});

test('H3: a search bar slid above its list is hidden until opened; one that never opens (sticky or absolute) fails', async () => {
  const r = await sweepFixtures();
  assert.equal(lines(on(r, 'flow:search')), '');
  for (const f of ['flow:search stuck', 'flow:search abs']) {
    const [i, ...rest] = on(r, f);
    assert.equal(rest.length, 0, lines(on(r, f)));
    assert.match(i.message, /step 4 \(expect "Recent searches" visible\) failed: .*in the page but not on the screen/);
  }
  // Closed properly (aria-hidden and inert), the bar is not a layout issue either.
  assert.equal(lines(on(r, '/search')), '');
});

test('H4: a slider with two rows of slides, the third column peeking in, has no overflow issues', async () => {
  const r = await sweepFixtures();
  assert.equal(lines(on(r, '/slider')), '');
  assert.equal(lines(on(r, 'flow:slider')), '');
});

test('H5: an optimistic update rolled back with an alert is a low note naming it; rolled back silently, a high revert', async () => {
  const r = await sweepFixtures();
  const [note, ...rest] = on(r, 'flow:rsvp');
  assert.equal(rest.length, 0, lines(on(r, 'flow:rsvp')));
  assert.equal(note.severity, 'low');
  assert.match(note.message, /went back to "12 going" with the message "This walk is full, so we could not save that\.": an update rolled back/);
  const silent = on(r, 'flow:rsvp silent');
  assert.equal(silent.length, 1, lines(silent));
  assert.equal(silent[0].severity, 'high');
  assert.match(silent[0].message, /showed "13 going" for \d+ ms, then went back to "12 going" \(what it showed before\): the change was undone/);
});

test('L1: a closed fixed basket sheet with its own list is hidden on a page that scrolls; opened, it shows', async () => {
  const r = await sweepFixtures();
  assert.equal(lines(on(r, 'flow:basket')), '');
});

// ---- The round 8 reviewer's apps (test/fixtures/review8) ----
const REVIEW8 = path.join(ROOT, 'test', 'fixtures', 'review8');
async function sweepApp(name, offset, args = []) {
  const r = await runCli(['run', '--serve', '.', '--port', String(await port(PORTS.round8 + offset)), '--out', tmpDir(), '--json', ...args], { cwd: path.join(REVIEW8, name) });
  assert.ok([0, 1].includes(r.code), r.stderr);
  return { code: r.code, report: JSON.parse(r.stdout) };
}

test('reviewer probes: strip retap (H2), collapsed bar (H3) and toast timer pass; P2 and the stuck bar fail', async () => {
  const b = await sweepApp('probe8b', 1, ['--states', 'light/small/default-text']);
  assert.equal(lines(aboveLow(b.report.issues)), '');
  const p = await sweepApp('bugs8', 2, ['--config', 'probe.config.json', '--states', 'light/small/default-text']);
  const flows = aboveLow(p.report.issues).filter((i) => i.check === 'flow');
  assert.deepEqual(flows.map((i) => i.screen).sort(), ['flow:P2 abs panel above scroll view'], lines(flows));
});

test('reviewer apps quarry, orchard, lumen and tallyho: no high; only the real medium bugs the reviewer named', async () => {
  for (const [name, offset] of [['quarry', 3], ['orchard', 4], ['lumen', 5], ['tallyho', 6]]) {
    const { report: rep } = await sweepApp(name, offset);
    const list = aboveLow(rep.issues);
    // lumen's pager really flickers; tallyho's long title really pokes above the screen with large text.
    const known = list.filter((i) => !(name === 'lumen' && i.check === 'flicker' && /"Get started" was replaced by "Next"/.test(i.message)) && !(name === 'tallyho' && i.check === 'cutoff' && /"Lantern-making for beginners" starts \d+px above the top of the screen/.test(i.message)));
    assert.equal(lines(known), '', name);
    if (name === 'orchard' || name === 'tallyho') assert.ok(rep.issues.some((i) => i.check === 'revert' && i.severity === 'low' && /rolled back with an error message/.test(i.message)), `${name}\n${lines(rep.issues)}`);
  }
});

test("round 8 reviewer's 16 planted bugs: all found (B3 included); the fixed copy has no high and its bar gets aria-hidden advice", async () => {
  const { code, report: rep } = await sweepApp('bugs8', 7);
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
  need(find('flow:B1 nickname', 'revert', /"Nickname: Wren" was showing/), 'B1 revert after the expect');
  need(find('flow:B2 sort sheet', 'flow', /in the page but not on the screen/), 'B2 sort sheet never opens');
  need(find('flow:B3 search bar', 'flow', /expected "Recent searches" to be visible, but it never appeared .*in the page but not on the screen/), 'B3 search bar never slides down');
  need(find('flow:B4 first tag', 'flow', /expected "Allotment" to be visible/), 'B4 tags off the start of the row');
  need(find('/photos', 'overflow', /cut off horizontally/), 'B5 grid of fixed columns');
  const b6 = find('flow:B6 refresh', 'flicker', /"0 friends nearby"/);
  need(b6, 'B6 flicker');
  assert.equal(b6.severity, 'medium');
  need(find('/plan', 'overflow', /cut off vertically/), 'B7 fixed-height plan cards');
  need(find('flow:B8 place order', 'flow', /"Place order" is covered/), 'B8 bar over Place order');
  const b9 = find('/prefs', 'overlap', /"Smart replies" is completely covered by "Beta"/);
  need(b9, 'B9 pill over the switch');
  assert.match(b9.fix, /marginLeft: -66px/);
  need(find('flow:B10 menu', 'flow', /"Help centre"/), 'B10 menu never opens');
  const b11 = find('flow:B11 pin', 'revert', /"Pinned notes: 1"/);
  need(b11, 'B11 silent revert');
  assert.equal(b11.severity, 'high');
  need(find('/player', 'tap-target', /20×20px/), 'B12 skip buttons');
  need(find('/about', 'contrast', /1\.75:1/), 'B13 dark footnote');
  need(find('/shop', 'overlap', /"Heritage tomato mix"/), 'B14 price tag over the title');
  need(find('flow:B15 quantity', 'flow', /"Qty: 3"/), 'B15 stale closure');
  need(find('/about', 'console-error', /Failed to load licence list/), 'B16 console error');

  const fixed = await sweepApp('bugs8-fixed', 8);
  assert.equal(fixed.code, 0);
  assert.equal(lines(fixed.report.issues.filter((i) => i.severity === 'high')), '');
  // Its search bar is parked above the list without aria-hidden: medium, with advice to hide it properly.
  const bar = fixed.report.issues.filter((i) => i.severity === 'medium');
  assert.ok(bar.every((i) => i.screen === '/inbox' && i.check === 'cutoff'), lines(bar));
  assert.match(bar[0].fix, /^If .* is a bar or panel meant to stay hidden until it is opened, hide it properly while it is closed: aria-hidden="true" and inert/);
});
