import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkOverflow, checkOverlap, checkCutoff, checkTapTargets, checkContrast, consoleIssues, runLayoutChecks, suggestColour, panelFix } from '../src/checks.js';
import { defaults } from '../src/config.js';
import { contrastRatio } from '../src/color.js';
import { snap, el, text, control } from './helpers.js';

const R = (x, y, w, h) => ({ x, y, w, h });

test('overflow: clipped text is reported once per container with a fix', () => {
  const s = snap({
    elements: [el('body'), el('.name', 'Alexandra'), el('.box')],
    texts: [
      text(1, 'Alexandra Montgomery-Smith', R(16, 70, 330, 30), { clip: { axis: 'x', by: 1, over: 180, box: R(16, 70, 150, 30) } }),
      text(1, 'second run in same box', R(16, 100, 330, 30), { clip: { axis: 'x', by: 1, over: 180, box: R(16, 70, 150, 30) } }),
      text(2, 'Tall text', R(0, 0, 100, 90), { clip: { axis: 'y', by: 2, over: 40, box: R(0, 0, 100, 44) } }),
    ],
  });
  const issues = checkOverflow(s);
  assert.equal(issues.length, 2);
  assert.match(issues[0].message, /cut off horizontally by 180px/);
  assert.match(issues[0].fix, /wrap|numberOfLines/);
  assert.match(issues[1].message, /vertically/);
  assert.match(issues[1].fix, /minHeight/);
});

test('overflow: elements past the screen edge, left or right', () => {
  const s = snap({ elements: [el('body'), el('.stats', '128 Notes'), el('.left')], wide: [{ el: 1, path: [1, 0], rect: R(16, 100, 400, 50) }, { el: 2, path: [2, 0], rect: R(-30, 0, 100, 20) }] });
  const issues = checkOverflow(s);
  assert.equal(issues.length, 2);
  assert.match(issues[0].message, /41px past the right edge/);
  assert.match(issues[1].message, /30px past the left edge/);
});

test('overlap: true positive between siblings', () => {
  const s = snap({ elements: [el('body'), el('.name'), el('.badge')], texts: [text(1, 'Alexandra', R(16, 70, 200, 30)), text(2, 'PRO', R(100, 72, 40, 22))] });
  const issues = checkOverlap(s);
  assert.equal(issues.length, 1);
  assert.match(issues[0].message, /"Alexandra" and "PRO" overlap/);
});

test('overlap: ignores parent/child, occluded items, tiny touches, stretched links and bar content', () => {
  const s = snap({
    elements: [el('body'), el('button'), el('span'), el('p1'), el('p2'), el('hidden'), el('a.stretched'), el('card'), el('header'), el('content')],
    texts: [
      text(2, 'Label', R(10, 10, 60, 20), { path: [2, 1, 0] }), // inside the button
      text(3, 'Line one', R(10, 100, 200, 20)),
      text(4, 'Line two', R(10, 118, 200, 20)), // 2px touch: below the 25% height rule
      text(5, 'Behind modal', R(10, 10, 60, 20), { occluded: true }),
      text(7, 'Card title', R(10, 300, 100, 20), { path: [7, 0] }),
      text(9, 'Content under header', R(10, 410, 200, 20), { path: [9, 0] }),
      text(8, 'Header text', R(10, 412, 200, 20), { path: [8, 0] }),
    ],
    interactives: [control(1, 'Label', R(0, 0, 100, 44)), control(6, '', R(0, 290, 375, 80), { transparent: true })],
    bars: [{ el: 8, path: [8, 0], rect: R(0, 400, 375, 50), anchor: 'top' }],
  });
  assert.deepEqual(checkOverlap(s), []);
});

test('overlap: fixed and non-fixed items are left to the cutoff check', () => {
  const s = snap({ elements: [el('body'), el('a'), el('b')], texts: [text(1, 'A', R(0, 0, 100, 20), { fixed: 3 }), text(2, 'B', R(0, 0, 100, 20))] });
  assert.equal(checkOverlap(s).length, 0);
});

test('cutoff: content under a top bar, under a bottom bar at max scroll, and above the screen', () => {
  const s = snap({
    elements: [el('body'), el('header'), el('h1'), el('nav'), el('p.last'), el('h2.high')],
    scroll: { width: 375, height: 1200 },
    texts: [
      text(2, 'Title', R(16, 20, 100, 30)),
      text(4, 'Last line', R(16, 1180, 100, 20)),
      text(5, 'Too high', R(16, -10, 100, 30)),
    ],
    bars: [
      { el: 1, path: [1, 0], rect: R(0, 0, 375, 56), anchor: 'top', above: [] },
      { el: 3, path: [3, 0], rect: R(0, 603, 375, 64), anchor: 'bottom', above: [] },
    ],
  });
  const issues = checkCutoff(s);
  const msgs = issues.map((i) => i.message).join('\n');
  assert.match(msgs, /"Title".*hidden under the header pinned to the top/);
  assert.match(msgs, /"Last line".*bar pinned to the bottom.*scrolled to the end/);
  assert.match(msgs, /"Too high" starts 10px above the top/);
});

test('cutoff: no false positives for padded content, items painted above the bar, or bar children', () => {
  const s = snap({
    elements: [el('body'), el('header'), el('h1'), el('button.avatar'), el('title-in-header')],
    texts: [text(2, 'Title', R(16, 72, 100, 30)), text(4, 'Inbox', R(16, 10, 100, 30), { path: [4, 1, 0] })],
    interactives: [control(3, 'Account', R(300, 34, 48, 48))],
    bars: [{ el: 1, path: [1, 0], rect: R(0, 0, 375, 56), anchor: 'top', above: [3] }],
  });
  assert.deepEqual(checkCutoff(s), []);
});

test('cutoff: a bottom bar does not hide content that can scroll inside an inner scroller', () => {
  const s = snap({
    elements: [el('body'), el('nav'), el('row')],
    texts: [text(2, 'Row 40', R(16, 620, 100, 20), { innerScroll: true })],
    bars: [{ el: 1, path: [1, 0], rect: R(0, 603, 375, 64), anchor: 'bottom', above: [] }],
  });
  assert.deepEqual(checkCutoff(s), []);
});

test('tap-target: sizes, severities and exceptions', () => {
  const s = snap({
    elements: [el('body'), el('.close'), el('.chip'), el('a.inline'), el('button[disabled]'), el('input'), el('.ok'), el('.behind')],
    interactives: [
      control(1, '×', R(0, 0, 20, 20)),
      control(2, 'Chip', R(0, 0, 80, 32)),
      control(3, 'terms', R(0, 0, 40, 18), { inline: true }),
      control(4, 'Off', R(0, 0, 20, 20), { disabled: true }),
      control(5, '', R(0, 0, 16, 16), { labelRect: R(0, 0, 300, 48) }),
      control(6, 'OK', R(0, 0, 44, 44)),
      control(7, 'Hidden', R(0, 0, 10, 10), { occluded: true }),
    ],
  });
  const issues = checkTapTargets(s, { min: 44 });
  assert.equal(issues.length, 2);
  assert.equal(issues[0].severity, 'medium');
  assert.match(issues[0].message, /20×20px/);
  assert.equal(issues[1].severity, 'low');
});

test('contrast: low contrast found, grouped, with a passing suggestion', () => {
  const grey = [196, 196, 196, 1];
  const s = snap({
    elements: [el('body'), el('p.synced'), el('p.other')],
    texts: [text(1, 'Last synced', R(0, 0, 100, 20), { fg: grey }), text(2, 'Also synced', R(0, 30, 100, 20), { fg: grey })],
  });
  const { issues } = checkContrast(s);
  assert.equal(issues.length, 1);
  assert.match(issues[0].message, /1\.74:1 \(#c4c4c4 on #ffffff\); WCAG AA needs 4\.5:1 \(2 text runs/);
  const hex = /about (#[0-9a-f]{6})/.exec(issues[0].fix)[1];
  const rgb = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  assert.ok(contrastRatio(rgb, [255, 255, 255]) >= 4.5);
});

test('contrast: large text uses 3:1, translucent text and dark canvas are handled', () => {
  const mid = [130, 130, 130, 1]; // 3.9:1 on white
  const s = snap({
    elements: [el('body'), el('h1'), el('p')],
    texts: [text(1, 'Big heading', R(0, 0, 200, 30), { fg: mid, fontSize: 26 }), text(2, 'small', R(0, 40, 100, 20), { fg: mid })],
  });
  assert.equal(checkContrast(s).issues.length, 1);
  const dark = snap({ elements: [el('body'), el('p')], canvas: [18, 18, 18, 1], texts: [text(1, 'Grey on dark', R(0, 0, 100, 20), { fg: [51, 51, 51, 1] })] });
  assert.match(checkContrast(dark).issues[0].message, /on #121212/);
  const faint = snap({ elements: [el('body'), el('p')], texts: [text(1, 'Faint', R(0, 0, 100, 20), { fg: [0, 0, 0, 0.25] })] });
  assert.equal(checkContrast(faint).issues.length, 1);
});

test('contrast: skips disabled, invisible and image-backed text (with a note)', () => {
  const s = snap({
    elements: [el('body'), el('a'), el('b'), el('c')],
    texts: [
      text(1, 'Disabled', R(0, 0, 10, 10), { fg: [230, 230, 230, 1], disabled: true }),
      text(2, 'Invisible', R(0, 0, 10, 10), { fg: [230, 230, 230, 1], alphaMul: 0 }),
      text(3, 'On a photo', R(0, 0, 10, 10), { fg: [230, 230, 230, 1], bgImage: true }),
    ],
  });
  const r = checkContrast(s);
  assert.equal(r.issues.length, 0);
  assert.match(r.notes[0], /skipped 1 text run/);
});

test('suggestColour lightens on dark backgrounds', () => {
  const hex = suggestColour([58, 58, 58], [18, 18, 18, 1], 4.5);
  assert.ok(parseInt(hex.slice(1, 3), 16) > 58);
});

test('console issues: page errors and console.error are high, deduplicated', () => {
  const issues = consoleIssues([
    { type: 'pageerror', text: 'TypeError: x is undefined' },
    { type: 'console', text: 'Failed to load avatar', location: 'app.js:1' },
    { type: 'console', text: 'Failed to load avatar', location: 'app.js:1' },
    { type: 'load', text: 'Page returned HTTP 404' },
  ]);
  assert.deepEqual(issues.map((i) => i.severity), ['high', 'high', 'high']);
  assert.match(issues[0].message, /Uncaught error/);
});

test('runLayoutChecks respects disabled checks', () => {
  const s = snap({ elements: [el('body'), el('.x')], interactives: [control(1, 'x', R(0, 0, 10, 10))], texts: [text(1, 'x', R(0, 0, 10, 10), { fg: [250, 250, 250, 1] })] });
  const config = defaults();
  assert.equal(runLayoutChecks(s, config).issues.length, 2);
  config.checks['tap-target'] = false;
  config.checks.contrast = false;
  assert.equal(runLayoutChecks(s, config).issues.length, 0);
});

// ---- Round 1 review regressions ----
import { PNG } from 'pngjs';
import { sampleBackground, inkRect, withoutIgnored } from '../src/checks.js';

test('overlap: lines whose glyph boxes only touch are not an overlap (Expo tab icon + label, MUI notch)', () => {
  // Two 16px lines whose content-area rects overlap by 4px: the ink does not.
  const s = snap({ elements: [el('body'), el('a'), el('b')], texts: [text(1, 'Upper line', R(0, 100, 120, 19)), text(2, 'Lower line', R(0, 115, 120, 19))] });
  assert.deepEqual(checkOverlap(s), []);
  assert.ok(inkRect(R(0, 0, 10, 19), 16).h < 19);
});

test('overlap: icon-font glyphs, labels on their own field, field adornments and box-less controls are skipped', () => {
  const s = snap({
    elements: [el('body'), el('icon'), el('label'), el('input'), el('a.link'), el('button.eye'), el('p')],
    texts: [
      text(1, '', R(10, 10, 24, 24), { icon: true }),
      text(6, 'Tab One', R(10, 20, 60, 16)),
      text(2, 'Shop', R(14, 92, 40, 16), { labelFor: 3 }),
      text(5, '◉', R(300, 110, 16, 16)),
    ],
    interactives: [
      control(3, 'Shop', R(0, 100, 343, 56), { tag: 'input' }),
      control(4, 'terms of service', R(0, 20, 300, 40), { paintsBox: false }),
    ],
  });
  assert.deepEqual(checkOverlap(s), []);
});

test('overlap: an inline link that wraps uses one rect per line, not its bounding box', () => {
  const s = snap({
    elements: [el('body'), el('a.terms'), el('a.privacy')],
    interactives: [
      control(1, 'terms of service', R(200, 0, 175, 20), { rects: [R(200, 0, 175, 20), R(0, 22, 60, 20)], paintsBox: true }),
      control(2, 'privacy policy', R(120, 22, 100, 20), { paintsBox: true }),
    ],
  });
  assert.deepEqual(checkOverlap(s), []);
});

test('overflow: a few px shaved off the bottom of the letters is low, real clipping stays high', () => {
  const s = snap({
    elements: [el('body'), el('.tab'), el('.pill')],
    texts: [
      text(1, 'Tab One', R(0, 0, 60, 20), { fontSize: 14, clip: { axis: 'y', by: 1, over: 6, box: R(0, 0, 60, 14) } }),
      text(2, 'Notifications paused today', R(0, 30, 100, 80), { fontSize: 19, clip: { axis: 'y', by: 2, over: 17, box: R(0, 30, 100, 63) } }),
    ],
  });
  const issues = checkOverflow(s);
  assert.deepEqual(issues.map((i) => i.severity), ['low', 'high']);
  assert.match(issues[0].message, /edge of "Tab One" is clipped by 6px/);
});

function pngWith(w, h, paint) {
  const p = new PNG({ width: w, height: h });
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) p.data.set([...paint(x, y), 255], (y * w + x) * 4);
  return p;
}

test('contrast: the background is read from the pixels, so a sibling banner behind the text counts', () => {
  // White text over a dark blue banner that is NOT an ancestor (ancestors say transparent over a white canvas).
  const png = pngWith(200, 60, (x, y) => (y >= 10 && y < 30 && x >= 10 && x < 60 && (x + y) % 3 === 0 ? [255, 255, 255] : [30, 58, 138]));
  const s = snap({ elements: [el('body'), el('h1')], texts: [text(1, 'Profile', R(10, 10, 50, 20), { fg: [255, 255, 255, 1] })] });
  assert.equal(checkContrast(s).issues.length, 1, 'ancestors alone get it wrong (white on white)');
  assert.deepEqual(checkContrast(s, { png }).issues, [], 'pixels see the dark banner');
  const bg = sampleBackground(png, [R(10, 10, 50, 20)], [255, 255, 255]);
  assert.ok(bg.uniform);
  assert.deepEqual(bg.bg.map(Math.round), [30, 58, 138]);
});

test('contrast: a varied background is at most low, with a scrim fix', () => {
  const png = pngWith(200, 60, (x) => (x < 35 ? [190, 190, 190] : [20, 20, 20]));
  const s = snap({ elements: [el('body'), el('h1')], texts: [text(1, 'Over a photo', R(10, 10, 50, 20), { fg: [255, 255, 255, 1] })] });
  const { issues } = checkContrast(s, { png });
  assert.equal(issues.length, 1);
  assert.equal(issues[0].severity, 'low');
  assert.match(issues[0].message, /not one colour/);
  assert.match(issues[0].fix, /scrim/);
});

test('contrast severity: medium below 3:1 for real copy; low for 3-4.5:1 and for 1-2 character text', () => {
  const s = snap({
    elements: [el('body'), el('a'), el('b'), el('c')],
    texts: [
      text(1, 'Inactive tab', R(0, 0, 100, 20), { fg: [142, 142, 143, 1] }), // 3.3:1
      text(2, 'RK', R(0, 30, 30, 20), { fg: [255, 255, 255, 1], layers: [[189, 189, 189, 1]] }), // 1.9:1, initials
      text(3, 'Faint copy', R(0, 60, 100, 20), { fg: [200, 200, 200, 1] }), // 1.7:1
    ],
  });
  const sev = Object.fromEntries(checkContrast(s).issues.map((i) => [i.text, i.severity]));
  assert.deepEqual(sev, { 'Inactive tab': 'low', RK: 'low', 'Faint copy': 'medium' });
});

test('contrast: one issue per colour pair even when large and normal text share it', () => {
  const s = snap({
    elements: [el('body'), el('h1'), el('p')],
    texts: [text(1, 'Big title', R(0, 0, 100, 30), { fg: [255, 255, 255, 1], fontSize: 28 }), text(2, 'Small text', R(0, 40, 100, 20), { fg: [255, 255, 255, 1] })],
  });
  assert.equal(checkContrast(s).issues.length, 1);
});

test('console: a missing favicon is low, not an app error', () => {
  const [i] = consoleIssues([{ type: 'console', text: 'Failed to load resource: the server responded with a status of 404 (Not Found)', location: 'http://x/favicon.ico' }]);
  assert.equal(i.severity, 'low');
  assert.match(i.fix, /favicon/);
});

// ---- Round 2 review regressions ----

test('N7: two controls overlapping by at least 8px both ways are high, whatever their area', () => {
  const s = snap({
    elements: [el('body'), el('.snooze'), el('.done')],
    interactives: [control(1, 'Snooze 10 min', R(16, 607, 180, 44), { paintsBox: true }), control(2, 'Mark as done', R(179, 607, 180, 44), { paintsBox: true })],
  });
  const [i] = checkOverlap(s);
  assert.equal(i.severity, 'high');
  assert.match(i.message, /"Snooze 10 min" and "Mark as done" overlap \(17×44px\)/);
  const touching = snap({ elements: s.elements, interactives: [control(1, 'a', R(0, 0, 100, 44), { paintsBox: true }), control(2, 'b', R(94, 0, 100, 44), { paintsBox: true })] });
  assert.deepEqual(checkOverlap(touching), [], '6px is below the 8px floor');
});

test('overlap involving text is medium (the letters are estimated)', () => {
  const s = snap({ elements: [el('body'), el('.name'), el('.badge')], texts: [text(1, 'Alexandra', R(16, 70, 200, 30)), text(2, 'PRO', R(100, 72, 40, 22))] });
  assert.equal(checkOverlap(s)[0].severity, 'medium');
});

test('N2: a floating layer (open menu, popover, elevated panel) covering content is not an overlap', () => {
  const s = snap({
    elements: [el('body'), el('p.meta'), el('[role=menu] button')],
    texts: [text(1, 'Last edited by Kim on Tuesday at 14:05.', R(16, 200, 300, 20))],
    interactives: [control(2, 'Delete', R(200, 190, 150, 44), { paintsBox: true, layer: 9 })],
  });
  assert.deepEqual(checkOverlap(s), []);
});

test('tap targets: WCAG 2.5.8 24×24 is medium, Apple 44 is low; UA controls and React Native Web switches are exceptions', () => {
  const s = snap({
    elements: [el('body'), el('a.tiny'), el('button.mid'), el('input[type=checkbox]'), el('input[role=switch]')],
    interactives: [
      control(1, 'x', R(0, 0, 18, 18)),
      control(2, 'Chip', R(0, 0, 80, 36)),
      control(3, 'Remember me', R(0, 0, 13, 13), { uaControl: true, tag: 'input', type: 'checkbox' }),
      control(4, 'Pinned only', R(0, 0, 40, 20), { rnwSwitch: true, tag: 'input' }),
    ],
  });
  const by = Object.fromEntries(checkTapTargets(s).map((i) => [i.text, i]));
  assert.equal(by.x.severity, 'medium');
  assert.match(by.x.message, /WCAG 2\.5\.8 needs at least 24×24/);
  assert.equal(by.Chip.severity, 'low');
  assert.equal(by['Remember me'].severity, 'low');
  assert.equal(by['Pinned only'].severity, 'low');
  assert.match(by['Pinned only'].message, /51×31 system switch/);
});

test('L3: several children sticking out of one container are one issue, on the container', () => {
  const s = snap({
    elements: [el('body'), el('[role=dialog]'), el('h2'), el('label'), el('label2')],
    wide: [2, 3, 4].map((id) => ({ el: id, path: [id, 1, 0], parent: 1, rect: R(16, id * 30, 418, 24) })),
  });
  const issues = checkOverflow(s);
  assert.equal(issues.length, 1);
  assert.match(issues[0].message, /3 elements inside `\[role=dialog\]` stick out 59px/);
  assert.match(issues[0].fix, /minWidth: 0/);
});

test('L2: content above the screen inside a too-tall bottom sheet gets a sheet fix, and cutoff is medium', () => {
  const s = snap({ elements: [el('body'), el('section > h2')], texts: [text(1, 'Edit reminder', R(16, -14, 200, 24), { sheet: true })] });
  const [i] = checkCutoff(s);
  assert.equal(i.severity, 'medium');
  assert.match(i.fix, /maxHeight: '100%'/);
});

test('data-screensweep-ignore drops items for all checks, or only the listed ones', () => {
  const s = snap({
    elements: [el('body'), el('a'), el('b')],
    texts: [text(1, 'Ignored everywhere', R(0, 0, 10, 10), { ignore: [] }), text(2, 'Contrast only', R(0, 0, 10, 10), { ignore: ['contrast'] })],
  });
  assert.deepEqual(withoutIgnored(s, 'contrast').texts.length, 0);
  assert.deepEqual(withoutIgnored(s, 'overlap').texts.map((t) => t.text), ['Contrast only']);
});

test('contrast under something partly covering the text (a toast) uses the CSS colours, not mid-animation pixels', () => {
  const png = new PNG({ width: 100, height: 40 });
  for (let i = 0; i < 100 * 40; i++) png.data.set([20, 20, 20, 255], i * 4);
  const s = snap({ elements: [el('body'), el('p')], texts: [text(1, 'Tab label', R(0, 0, 60, 20), { fg: [17, 17, 17, 1], partlyCovered: true })] });
  assert.deepEqual(checkContrast(s, { png }).issues, [], 'dark toast pixels are ignored; dark text on the white canvas is fine');
});

// ---- Round 3 review regressions ----

test('L6: text below 1.5:1 (black on black) is high; 1.5-3:1 stays medium', () => {
  const s = snap({
    elements: [el('body'), el('a'), el('b')],
    texts: [
      text(1, 'Delivery note', R(0, 0, 100, 20), { fg: [0, 0, 0, 1], layers: [[0, 0, 0, 1]] }), // 1.00:1
      text(2, 'Faint copy', R(0, 30, 100, 20), { fg: [200, 200, 200, 1] }), // 1.7:1
    ],
  });
  const by = Object.fromEntries(checkContrast(s).issues.map((i) => [i.text, i]));
  assert.equal(by['Delivery note'].severity, 'high');
  assert.match(by['Delivery note'].message, /1\.00:1.*practically invisible/);
  assert.equal(by['Faint copy'].severity, 'medium');
});

test('L8: text over a varied background is grouped apart from the same colour pair on a solid background', () => {
  // "Ends tonight" sits over red with a navy stripe (varied; its worst part is the red), "-20%" over solid red:
  // the same white-on-red pair, but one is "check by eye" (low) and the other a plain medium finding.
  const red = [248, 113, 113];
  const png = pngWith(200, 60, (x, y) => (y < 20 && x >= 10 && x < 30 ? [20, 30, 90] : red));
  const fg = [255, 255, 255, 1];
  const s = snap({
    elements: [el('body'), el('.ends'), el('.sale')],
    texts: [text(1, 'Ends tonight', R(10, 0, 60, 20), { fg, layers: [[...red, 1]] }), text(2, '-20%', R(10, 30, 40, 20), { fg, layers: [[...red, 1]] })],
  });
  const issues = checkContrast(s, { png }).issues;
  assert.equal(issues.length, 2, JSON.stringify(issues.map((i) => i.message)));
  const solid = issues.find((i) => i.text === '-20%');
  assert.equal(solid.severity, 'medium');
  assert.doesNotMatch(solid.message, /not one colour/);
  const varied = issues.find((i) => i.text === 'Ends tonight');
  assert.equal(varied.severity, 'low');
  assert.match(varied.message, /not one colour/);
});

test('L8: a group is described by the member that sets its severity', () => {
  const s = snap({
    elements: [el('body'), el('.count'), el('.badge')],
    texts: [text(1, '2', R(0, 0, 20, 20), { fg: [255, 255, 255, 1], layers: [[248, 113, 113, 1]] }), text(2, '-20%', R(0, 30, 40, 20), { fg: [255, 255, 255, 1], layers: [[248, 113, 113, 1]] })],
  });
  const [i] = checkContrast(s).issues;
  assert.equal(i.severity, 'medium');
  assert.match(i.message, /^Text "-20%"/);
});

test('L4: an opaque box painted over the end of a line of text is an overlap, with a reserve-space fix', () => {
  const s = snap({
    elements: [el('body'), el('.card > h2'), el('.card > .pill')],
    texts: [text(1, 'Merino socks, pack of three', R(16, 16, 260, 24), { fontSize: 18 })],
  });
  s.covers = [{ el: 2, path: [2, 0], text: 0, box: R(240, 14, 90, 26), label: '£18.00' }];
  const [i] = checkOverlap(s);
  assert.ok(i, 'reported');
  assert.equal(i.severity, 'medium');
  assert.match(i.message, /"£18\.00" is drawn over part of "Merino socks, pack of three"/);
  assert.match(i.fix, /reserve space/);
  // A box that only touches the edge of the line box (not the letters) is not reported.
  s.covers = [{ el: 2, path: [2, 0], text: 0, box: R(274, 14, 90, 26), label: '£18.00' }];
  assert.deepEqual(checkOverlap(s), []);
  // Ignored text drops the cover too.
  s.texts[0].ignore = [];
  s.covers = [{ el: 2, path: [2, 0], text: 0, box: R(240, 14, 90, 26), label: '£18.00' }];
  assert.deepEqual(runLayoutChecks(s, defaults()).issues.filter((x) => x.check === 'overlap'), []);
});

test('L3: a range input that ignores taps is judged by its thumb', () => {
  const s = snap({
    elements: [el('body'), el('input')],
    interactives: [control(1, 'Minimum price', R(16, 12, 298, 20), { tag: 'input', type: 'range', thumb: R(40, 10, 28, 28) })],
  });
  const [i] = checkTapTargets(s);
  assert.equal(i.severity, 'low');
  assert.match(i.message, /28×28px.*its thumb/);
});

test('L5: content above the screen in a dialog centred too high names the offset that puts it there', () => {
  const s = snap({ elements: [el('body'), el('#dt'), el('#dlg')], texts: [text(1, 'How was your run?', R(36, -14, 200, 28), { panel: { el: 2, role: 'dialog', position: 'fixed', top: 227, ty: -264, marginTop: 0, height: 528, above: 37 } })] });
  const [i] = checkCutoff(s);
  assert.match(i.fix, /The dialog `#dlg` \(528px tall\) is positioned so its top edge is 37px above the screen, by top: 227px \(34% of the screen height\) with a vertical transform of -264px/);
  assert.match(i.fix, /instead of 50%/);
  assert.equal(panelFix(s, { el: 2, role: '', position: 'absolute', top: 10, ty: 0, marginTop: -60, height: 900, above: 50 }).startsWith('The absolute panel `#dlg` is 900px tall'), true);
  assert.match(panelFix(s, { el: 2, role: '', position: 'absolute', top: 10, ty: 0, marginTop: -60, height: 300, above: 50 }), /marginTop: -60px.*safe-area/);
});
