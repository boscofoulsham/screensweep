// Real Chrome against the fixture pages in test/fixtures/exact: the exact checks find the planted bugs, never
// fire on intended patterns (an inverted list, carousels, a tab view, ellipsis, a line clamp, wrapped text), and
// the layout notes describe what needs judging. Nothing here depends on timing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { readPng } from '../src/visual.js';
import { runCli, tmpDir, ROOT, PORTS, port } from './helpers.js';

const DIR = path.join(ROOT, 'test', 'fixtures', 'exact');
const STATES = 'light/small/default-text,dark/large/large-text';
let report;

async function sweep() {
  if (report) return report;
  const out = tmpDir();
  const cwd = tmpDir();
  fs.writeFileSync(path.join(cwd, 'screensweep.config.json'), JSON.stringify({ routes: ['/bugs.html', '/clean.html', '/notes.html', '/wide.html', '/moving.html', '/readable.html', '/layers.html', '/fields.html', '/bar.html', '/left.html'], burst: { onLoad: 'none' } }));
  const r = await runCli(['run', '--serve', DIR, '--port', String(await port(PORTS.browser)), '--out', out, '--states', STATES, '--json', '--fail-on', 'low'], { cwd });
  assert.equal(r.stderr, '');
  assert.equal(r.code, 1);
  report = JSON.parse(r.stdout);
  return report;
}
const on = (rep, screen) => ({
  issues: rep.issues.filter((i) => i.screen === screen),
  notes: rep.notes.filter((n) => n.screen === screen),
});

test('exact checks find each planted bug, in both states', async () => {
  const rep = await sweep();
  const { issues } = on(rep, '/bugs.html');
  const find = (check, re) => issues.filter((i) => i.check === check && re.test(i.message));
  const name = find('overflow', /^Text "Alexandra Montgomery-Smith of Example Street" is cut off horizontally by \d+px/);
  assert.equal(name.length, 2, 'nowrap name in a 150px box that hides its overflow');
  assert.ok(name.every((i) => i.severity === 'high' && i.selector === '#name'));
  assert.equal(find('overflow', /^Text "Notifications paused for today and tomorrow" is cut off vertically/).length, 2, 'a fixed-height pill');
  const spill = find('overflow', /^Text "Membership renewal reminder" runs \d+px past the right edge of its own box/);
  assert.equal(spill.length, 2);
  assert.ok(spill.every((i) => i.severity === 'medium'));
  const wide = find('overflow', /^Element sticks out 32px past the right edge of the 375px-wide screen \("Three"\)/);
  assert.equal(wide.length, 1, 'three 125px cards only stick out on the small phone');
  assert.equal(wide[0].state, 'light/small/default-text');
  const pale = find('contrast', /^Text "Last synced two minutes ago" has contrast 1\.74:1 \(#c4c4c4 on #ffffff\)/);
  assert.equal(pale.length, 2, 'the page has no dark styles, so both states');
  assert.equal(find('tap-target', /^Tap target "Dismiss tip" is 20×20px; WCAG 2\.5\.8 needs at least 24×24\./).length, 2);
  const emoji = find('contrast', /^Text "Watered today 🌱" has contrast 1\.88:1 \(#bdbdbd on #ffffff\)/);
  assert.equal(emoji.length, 2, 'an emoji does not hide a real one: the other words are measured');
  assert.ok(issues.every((i) => i.crop && fs.existsSync(i.crop)), 'every layout issue has a crop');
});

test('no exact check fires on intended patterns: inverted and reversed lists, carousels, a tab view, ellipsis, line clamp, wrapped text, a code block, a skip link', async () => {
  const rep = await sweep();
  const { issues, notes } = on(rep, '/clean.html');
  assert.deepEqual(issues.map((i) => `${i.state} ${i.check}: ${i.message}`), []);
  // The carousel's next slides and the tab view's other page are hidden by their containers: notes, not issues.
  const clipped = notes.filter((n) => n.kind === 'clipped');
  assert.ok(clipped.some((n) => /Featured walk/.test(n.text)), 'carousel slides');
  assert.ok(clipped.some((n) => /Week 1: 12 km/.test(n.text) && /transform matrix/.test(n.observed)), 'the other tab page, with its transform');
  assert.ok(!notes.some((n) => /Message \d+: plans|Oldest note/.test(n.text ?? '')), 'nothing about the inverted or reversed lists');
  assert.deepEqual(notes.filter((n) => n.kind === 'covered' || n.kind === 'background').map((n) => n.observed), [], 'a bar the list scrolls clear of, text behind a panel with a gradient');
  assert.ok(!notes.some((n) => /Skip to content/.test(n.text ?? '')), 'nothing about the visually hidden skip link');
});

test('layout notes: a panel above a list scrolled to its end, a sticky bar pushed out of view, a badge over a name, a gradient', async () => {
  const rep = await sweep();
  const { issues, notes } = on(rep, '/notes.html');
  const kinds = (k) => notes.filter((n) => n.kind === k && n.state === 'light/small/default-text');
  const un = kinds('unreachable');
  assert.ok(un.some((n) => /^"Search this chat" is rendered but not visible, and scrolling did not bring it into view: .*placed by transform matrix\(1, 0, 0, 1, 0, -\d+\)/.test(n.observed)), JSON.stringify(un));
  assert.ok(kinds('sticky').some((n) => /^The sticky element "Delete 1 selected" \(top: auto, bottom: 0px, transform matrix\(1, 0, 0, 1, 0, [\d.]+\)\) is not in view where it sticks/.test(n.observed)));
  assert.ok(kinds('covered').some((n) => /"PRO".* is drawn over part of "Jordan Example-Person"/.test(n.observed)));
  assert.ok(kinds('background').some((n) => /^"Pale words on a gradient" in #bbbbbb: its colours include a background image or gradient/.test(n.observed)));
  assert.equal(issues.filter((i) => i.severity !== 'low').length, 0, 'none of these is an exact failure');
  for (const n of notes) {
    assert.equal(n.severity, undefined);
    assert.equal(n.fix, undefined);
    assert.ok(n.evidence.screenshot && fs.existsSync(n.evidence.screenshot));
    if (n.evidence.crop) assert.ok(fs.existsSync(n.evidence.crop));
  }
  // A sheet parked below the screen: the whole screen with an arrow, never a strip of its edge.
  const sheet = un.find((n) => /^"Options for this list" is rendered but not visible/.test(n.observed));
  assert.equal(sheet.evidence.crop, undefined);
  const marker = readPng(sheet.evidence.marker);
  assert.deepEqual([marker.width, marker.height], [375, 667]);
  for (const n of notes.filter((x) => x.evidence.crop)) assert.ok(readPng(n.evidence.crop).height >= 16, n.observed);
});

test('a drawer parked off the side by a position or transform: a sideways note, not an exact failure', async () => {
  const rep = await sweep();
  const { issues, notes } = on(rep, '/wide.html');
  assert.deepEqual(issues, []);
  // One note: the slides of the carousel on the page are inside a box that hides them, so they do not widen it.
  assert.deepEqual(notes.filter((n) => n.kind === 'sideways').map((n) => n.text), ['Menu', 'Menu']);
  assert.ok(notes.some((n) => n.kind === 'sideways' && /The page can be scrolled sideways .* "Menu".* placed by (transform|position)/.test(n.observed)));
});

test('text caught moving while the screen is captured is not judged for contrast', async () => {
  const rep = await sweep();
  const { issues, notes } = on(rep, '/moving.html');
  assert.deepEqual(issues, []);
  assert.ok(!notes.some((n) => n.kind === 'background'));
  // The exit code comes from issues only: the notes on the other pages do not change it, the planted bugs do.
  assert.equal(rep.summary.exitCode, 1);
  assert.equal(rep.reportVersion, 2);
});

test('readable text over a picture, a gradient or a layer is never a contrast issue, with or without an emoji or a symbol', async () => {
  const rep = await sweep();
  const { issues, notes } = on(rep, '/readable.html');
  assert.deepEqual(issues, []);
  // Only what the pixels cannot settle: a word that is all symbols (no ratio), and text that lives on its shadow.
  assert.deepEqual([...new Set(notes.map((n) => `${n.kind}: ${n.text}`))].sort(), ['background: Finch®™', 'background: Outlined words']);
  assert.ok(!/:1/.test(notes.find((n) => n.text === 'Finch®™').observed));
});

test('a bar that a list scrolls clear of gives no note; text behind a panel gets a covered note, never one about its colours', async () => {
  const rep = await sweep();
  const { issues, notes } = on(rep, '/layers.html');
  assert.deepEqual(issues.map((i) => i.message), []);
  assert.deepEqual(notes.map((n) => `${n.kind}: ${n.text.split(' / ')[0]}`), Array(2).fill('covered: Behind the open player'));
});

test('contrast reads the text inside form fields: a value, a choice and a placeholder', async () => {
  const { issues, notes } = on(await sweep(), '/fields.html');
  const pale = issues.filter((i) => i.check === 'contrast' && i.state === 'light/small/default-text');
  assert.deepEqual(pale.map((i) => i.selector).sort(), ['#pale-area', '#pale-hint', '#pale-secret', '#pale-select', '#pale-value']);
  assert.ok(pale.every((i) => i.severity === 'medium'));
  assert.match(pale.find((i) => i.selector === '#pale-value').message, /^Text "North bed" has contrast 1\.61:1 \(#cccccc on #ffffff\)/);
  assert.match(pale.find((i) => i.selector === '#pale-secret').message, /^Text "\(a password\)"/);
  assert.ok(!JSON.stringify(issues).includes('not-a-real-one'), 'a password is never printed');
  assert.deepEqual(notes.filter((n) => n.kind === 'background'), []);
});

test('text behind a fixed bar gets no background note, also after texts further down the page were looked at', async () => {
  const { issues, notes } = on(await sweep(), '/bar.html');
  assert.deepEqual(notes.filter((n) => n.kind === 'background'), []);
  assert.deepEqual(issues.filter((i) => i.check === 'contrast'), []);
});

test('a column that stays hidden when its tab is opened has a note of its own', async () => {
  const out = tmpDir();
  const cwd = tmpDir();
  const flows = [{ name: 'week', steps: [{ goto: '/tides.html' }, { tap: 'This week' }, { expect: 'First high' }] }];
  fs.writeFileSync(path.join(cwd, 'screensweep.config.json'), JSON.stringify({ routes: ['/tides.html'], flows, burst: { onLoad: 'none' } }));
  const r = await runCli(['run', '--serve', DIR, '--port', String(await port(PORTS.browser)), '--out', out, '--states', 'light/small/default-text', '--json'], { cwd });
  const clipped = JSON.parse(r.stdout).notes.filter((n) => n.kind === 'clipped');
  const still = clipped.filter((n) => /is still hidden entirely by/.test(n.observed));
  assert.equal(still.length, 1);
  assert.match(still[0].observed, /^"Second high" is still hidden/);
  assert.match(still[0].step, /This week/);
});

test('an element past the left edge of the screen is found too', async () => {
  const { issues } = on(await sweep(), '/left.html');
  const out = issues.filter((i) => i.check === 'overflow');
  assert.equal(out.length, 2, 'in both states');
  assert.ok(out.every((i) => i.selector === '#card' && /40px past the left edge/.test(i.message)), out.map((i) => i.message).join('\n'));
});
