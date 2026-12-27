// Unit tests for the exact checks and the layout notes (src/checks.js), on hand-made snapshots.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PNG } from 'pngjs';
import {
  checkOverflow,
  checkTapTargets,
  checkContrast,
  layoutNotes,
  runLayoutChecks,
  consoleIssues,
  paintedColours,
  sampleBackground,
  inkRect,
  suggestColour,
  ref,
} from '../src/checks.js';
import { defaults } from '../src/config.js';
import { contrastRatio } from '../src/color.js';

const W = { width: 375, height: 667 };
// elements[i] for every id used: id 0 is the page, the others are named by their selector.
function snap(over = {}) {
  const ids = over.ids || ['#page', '#box', '#text', '#clip', '#track', '#other', '#more'];
  return {
    url: 'http://x/',
    path: '/',
    viewport: W,
    scroll: { width: 375, height: 667 },
    canvas: [255, 255, 255, 1],
    elements: ids.map((s) => ({ selector: s, tag: 'div', testID: null, text: '', role: null, label: null })),
    texts: [],
    interactives: [],
    wide: [],
    sideways: [],
    unreachable: [],
    covered: [],
    stuck: [],
    ...over,
  };
}
const R = (x, y, w, h) => ({ x, y, w, h });
// A text item: `rects` are its lines; `block` the content box of its own block; clips are null unless given.
function text(over = {}) {
  const rects = over.rects || [R(10, 10, 100, 20)];
  return {
    el: 2,
    block: 1,
    blockBox: R(10, 10, 200, 20),
    blockPad: R(10, 10, 200, 20),
    text: 'Hello there',
    rects,
    vis: rects,
    fontSize: 16,
    fontWeight: '400',
    fg: [17, 17, 17, 1],
    layers: [{ bg: [0, 0, 0, 0], opacity: 1 }],
    unknowable: null,
    disabled: false,
    rot: false,
    icon: false,
    clipX: null,
    clipY: null,
    clamp: false,
    srOnly: false,
    hiddenSubtree: false,
    fixed: false,
    occluded: false,
    ignore: null,
    ...over,
  };
}
const clip = (box, over = {}) => ({ el: 3, box, scroll: false, flow: true, tiny: false, ellipsis: false, moved: [], ...over });

test('overflow: text wider than its own box, cut by that box, is a high issue', () => {
  const t = text({ rects: [R(10, 10, 300, 20)], blockBox: R(10, 10, 150, 20), blockPad: R(10, 10, 150, 20), clipX: clip(R(10, 10, 150, 20), { el: 1 }) });
  const { issues, notes } = checkOverflow(snap({ texts: [t] }));
  assert.equal(issues.length, 1);
  assert.equal(issues[0].severity, 'high');
  assert.equal(issues[0].message, 'Text "Hello there" is cut off horizontally by 150px (its container hides the overflow).');
  assert.equal(issues[0].key, 'clip|#box|x');
  assert.match(issues[0].fix, /wrap or shrink inside `#box`/);
  assert.equal(notes.length, 0);
});

test('overflow: an ellipsis, a scroll view or the visually-hidden pattern is never "cut off"', () => {
  const wide = { rects: [R(10, 10, 300, 20)], blockBox: R(10, 10, 150, 20), blockPad: R(10, 10, 150, 20) };
  for (const c of [{ ellipsis: true }, { scroll: true, el: 1 }, { tiny: true }]) {
    const r = checkOverflow(snap({ texts: [text({ ...wide, clipX: clip(R(10, 10, 150, 20), c) })] }));
    assert.equal(r.issues.length, 0, JSON.stringify(c));
  }
  assert.equal(checkOverflow(snap({ texts: [text({ ...wide, srOnly: true, clipX: clip(R(10, 10, 150, 20)) })] })).issues.length, 0);
});

test('overflow: text that fits its own box but whose box crosses the clip edge (a carousel slide) is a clipped note', () => {
  const t = text({ rects: [R(330, 10, 80, 20)], blockBox: R(330, 10, 120, 20), blockPad: R(330, 10, 120, 20), clipX: clip(R(0, 0, 375, 300)) });
  const { issues, notes } = checkOverflow(snap({ texts: [t] }));
  assert.equal(issues.length, 0);
  assert.equal(notes.length, 1);
  assert.equal(notes[0].kind, 'clipped');
  assert.equal(notes[0].observed, '"Hello there" is partly cut off by `#clip`, which hides its overflow (35px past its edge); the text fits its own box: its box is what sits across the edge.');
  assert.equal(notes[0].severity, undefined);
  assert.equal(notes[0].fix, undefined);
});

test('overflow: text moved by a transform between it and the clip, or hidden entirely, is a clipped note naming the transform', () => {
  const moved = clip(R(0, 0, 375, 300), { flow: false, moved: [{ el: 4, position: 'relative', transform: 'matrix(1, 0, 0, 1, -375, 0)' }] });
  const cut = text({ rects: [R(300, 10, 150, 20)], blockBox: R(300, 10, 100, 20), clipX: moved });
  let r = checkOverflow(snap({ texts: [cut] }));
  assert.equal(r.issues.length, 0);
  assert.match(r.notes[0].observed, /partly cut off by `#clip`.*between them, `#track` is placed by transform matrix\(1, 0, 0, 1, -375, 0\)\./);
  const gone = text({ text: 'Slide 3', rects: [R(500, 10, 80, 20)], blockBox: R(500, 10, 100, 20), clipX: moved });
  const gone2 = text({ el: 6, text: 'Slide 4', rects: [R(700, 10, 80, 20)], blockBox: R(700, 10, 100, 20), clipX: moved });
  r = checkOverflow(snap({ texts: [gone, gone2] }));
  assert.equal(r.notes.length, 1);
  assert.match(r.notes[0].observed, /^"Slide 3" \(and 1 more text\) is hidden entirely by `#clip`, which hides its overflow: up to 405px past its edge/);
  assert.equal(r.notes[0].key, 'clipped|#clip|whole');
});

test('overflow: a box that code has scrolled (a carousel moved by scrollLeft, a wheel picker) gives a note, not an issue', () => {
  const t = text({ rects: [R(10, 0, 100, 20)], clipY: clip(R(10, 10, 200, 24), { flow: false, scrolled: 33 }) });
  const { issues, notes } = checkOverflow(snap({ texts: [t] }));
  assert.deepEqual(issues, []);
  assert.match(notes[0].observed, /partly cut off by `#clip`.*code has scrolled `#clip` by 33px\.$/);
});

test('overflow: cut vertically in normal flow is high, a shaved edge is low, a line clamp is nothing, a moved box is a note', () => {
  const two = [R(10, 10, 100, 20), R(10, 30, 100, 20)];
  const fixedHeight = clip(R(10, 10, 200, 24));
  let r = checkOverflow(snap({ texts: [text({ rects: two, clipY: fixedHeight })] }));
  assert.equal(r.issues[0].severity, 'high');
  assert.match(r.issues[0].message, /cut off vertically by 14px/);
  assert.equal(r.issues[0].key, 'clip|#clip|y');
  r = checkOverflow(snap({ texts: [text({ rects: [R(10, 10, 100, 20)], clipY: clip(R(10, 10, 200, 14)) })] }));
  assert.equal(r.issues[0].severity, 'low', 'less than half the font size: the edge of the letters');
  assert.match(r.issues[0].message, /^The edge of "Hello there" is cut off by \dpx/);
  assert.equal(checkOverflow(snap({ texts: [text({ rects: two, clipY: fixedHeight, clamp: true })] })).issues.length, 0);
  r = checkOverflow(snap({ texts: [text({ rects: two, clipY: clip(R(10, 10, 200, 24), { flow: false }) })] }));
  assert.equal(r.issues.length, 0);
  assert.equal(r.notes[0].kind, 'clipped');
});

test('overflow: a tight line height is not overflow (the ink is measured, not the font box)', () => {
  // A 20px font box in a 16px-high box: the ink (inkRect) fits.
  assert.deepEqual(Object.values(inkRect(R(0, 0, 50, 20), 16)).map((v) => v.toFixed(2)), ['0.00', '2.88', '50.00', '15.20']);
  const r = checkOverflow(snap({ texts: [text({ rects: [R(10, 8, 100, 20)], clipY: clip(R(10, 10, 200, 16)) })] }));
  assert.equal(r.issues.length, 0);
});

test('overflow: text running past its own box with nothing cutting it is a medium spill; 2px or less is not', () => {
  let r = checkOverflow(snap({ texts: [text({ rects: [R(10, 10, 180, 20)], blockBox: R(10, 10, 150, 20), blockPad: R(10, 10, 160, 20) })] }));
  assert.equal(r.issues.length, 1);
  assert.equal(r.issues[0].severity, 'medium');
  assert.equal(r.issues[0].message, 'Text "Hello there" runs 20px past the right edge of its own box, over whatever is next to it.');
  r = checkOverflow(snap({ texts: [text({ rects: [R(10, 10, 162, 20)], blockBox: R(10, 10, 150, 20), blockPad: R(10, 10, 160, 20) })] }));
  assert.equal(r.issues.length, 0);
  const glyph = text({ text: '\ue157', icon: true, rects: [R(10, 10, 18, 18)], blockBox: R(10, 10, 14, 18), blockPad: R(10, 10, 14, 18) });
  assert.equal(checkOverflow(snap({ texts: [glyph] })).issues.length, 0);
  assert.equal(checkOverflow(snap({ texts: [{ ...glyph, icon: false }] })).issues.length, 1);
});

test('overflow: in a view that only scrolls sideways, text past its own box counts only when it runs over something', () => {
  const t = { rects: [R(10, 10, 600, 20)], blockBox: R(10, 10, 300, 20), clipX: clip(R(0, 0, 340, 60), { scroll: true }) };
  assert.equal(checkOverflow(snap({ texts: [text({ ...t, beside: false })] })).issues.length, 0);
  assert.equal(checkOverflow(snap({ texts: [text({ ...t, beside: true })] })).issues.length, 1);
});

test('overflow: anything that moved while it was measured, or is rotated, is left out', () => {
  const t = { rects: [R(10, 10, 300, 20)], blockBox: R(10, 10, 150, 20), blockPad: R(10, 10, 150, 20), clipX: clip(R(10, 10, 150, 20)) };
  assert.equal(checkOverflow(snap({ texts: [text({ ...t, moving: true })] })).issues.length, 0);
  assert.equal(checkOverflow(snap({ texts: [text({ ...t, rot: true })] })).issues.length, 0);
  const s = snap({ texts: [text(t)] });
  assert.equal(runLayoutChecks(s, defaults(), { moved: { texts: [0], controls: [] } }).issues.length, 0);
  assert.equal(runLayoutChecks(s, defaults(), { moved: { texts: [], controls: [] } }).issues.length, 1);
});

test('overflow: elements past the screen edge in normal flow, one issue per container', () => {
  let r = checkOverflow(snap({ wide: [{ el: 1, parent: -1, rect: R(0, 0, 416, 40), text: '128 Notes' }] }));
  assert.equal(r.issues.length, 1);
  assert.equal(r.issues[0].message, 'Element sticks out 41px past the right edge of the 375px-wide screen ("128 Notes"), so it is cut off or the page scrolls sideways.');
  assert.equal(r.issues[0].key, 'wide|#box');
  r = checkOverflow(
    snap({
      wide: [
        { el: 2, parent: 1, rect: R(300, 0, 100, 40), text: 'A' },
        { el: 5, parent: 1, rect: R(-30, 0, 100, 40), text: 'B' },
      ],
    }),
  );
  assert.equal(r.issues.length, 1);
  assert.match(r.issues[0].message, /^2 elements inside `#box` stick out 30px past the left edge/);
});

const control = (over = {}) => ({ el: 1, rect: R(0, 0, 48, 48), clippedAway: false, sideOff: false, tag: 'button', role: '', type: '', name: 'Go', inline: false, uaControl: false, rnwSwitch: false, thumb: null, labelRect: null, styleKey: 'div > button.go', disabled: false, hiddenSubtree: false, ignore: null, ...over });

test('tap-target: below 24px is medium (WCAG 2.5.8), below 44px low, with the documented exceptions', () => {
  let r = checkTapTargets(snap({ interactives: [control({ rect: R(0, 0, 20, 20), name: 'Dismiss tip' })] }));
  assert.equal(r[0].severity, 'medium');
  assert.equal(r[0].message, 'Tap target "Dismiss tip" is 20×20px; WCAG 2.5.8 needs at least 24×24.');
  r = checkTapTargets(snap({ interactives: [control({ rect: R(0, 0, 100, 30) })] }));
  assert.equal(r[0].severity, 'low');
  assert.match(r[0].message, /100×30px; Apple's guideline is 44×44/);
  assert.equal(checkTapTargets(snap({ interactives: [control({ rect: R(0, 0, 44, 44) })] })).length, 0);
  for (const over of [{ inline: true }, { disabled: true }, { srOnly: true }, { clippedAway: true }, { sideOff: true }, { moving: true }]) {
    assert.equal(checkTapTargets(snap({ interactives: [control({ rect: R(0, 0, 10, 10), ...over })] })).length, 0, JSON.stringify(over));
  }
  assert.equal(checkTapTargets(snap({ interactives: [control({ rect: R(0, 0, 13, 13), uaControl: true })] }))[0].severity, 'low', 'browser-drawn controls are a WCAG exception');
  assert.equal(checkTapTargets(snap({ interactives: [control({ rect: R(0, 0, 13, 13), labelRect: R(0, 0, 200, 48) })] })).length, 0, 'a label makes it bigger');
  const scaled = (w, h) => checkTapTargets(snap({ interactives: [control({ rect: R(0, 0, 80, 35), layout: { w, h } })] })).length;
  assert.equal(scaled(100, 44), 0, 'a slide drawn at 80% is judged at its layout size');
  assert.equal(scaled(100, 40), 1);
  assert.equal(checkTapTargets(snap({ interactives: [control({ rect: R(0, 0, 50, 50), layout: { w: 40, h: 40 } })] })).length, 0, 'enlarged: the size on the screen');
  const sw = checkTapTargets(snap({ interactives: [control({ rect: R(0, 0, 40, 20), rnwSwitch: true, name: 'Wi-Fi' })] }));
  assert.match(sw[0].message, /51×31px.*measured as the 51×31 iOS system switch/);
  const th = checkTapTargets(snap({ interactives: [control({ rect: R(0, 0, 300, 4), thumb: R(0, 0, 16, 16) })] }));
  assert.match(th[0].message, /16×16px.*its thumb/);
});

test('tap-target: the same small style repeated is one issue with a count', () => {
  const list = ['A', 'B', 'C'].map((name, i) => control({ el: i + 1, rect: R(i * 40, 0, 32, 32), name, styleKey: 'div.row > span.chip' }));
  const r = checkTapTargets(snap({ interactives: list }));
  assert.equal(r.length, 1);
  assert.equal(r[0].message, '3 tap targets with the same style ("A", "B", "C") are 32×32px; Apple\'s guideline is 44×44.');
  assert.equal(r[0].key, 'tapgroup|div.row > span.chip|32x32');
  assert.equal(r[0].group, undefined);
});

// A screenshot: `bg` everywhere, with every other column of the text's box in `fg` (glyph pixels).
function pngWith(bg, fg, box, other = null) {
  const png = new PNG({ width: 375, height: 100 });
  for (let y = 0; y < 100; y++) {
    for (let x = 0; x < 375; x++) {
      const i = (y * 375 + x) * 4;
      let c = bg;
      if (other && x >= other.x && x < other.x + other.w) c = other.c;
      if (x >= box.x && x < box.x + box.w && y >= box.y && y < box.y + box.h && x % 4 === 0) c = fg;
      png.data[i] = c[0];
      png.data[i + 1] = c[1];
      png.data[i + 2] = c[2];
      png.data[i + 3] = 255;
    }
  }
  return png;
}

// The contrast check on one text, with a screenshot that shows what the styles say (or `bg`).
const seen = (t, bg = [255, 255, 255]) => checkContrast(snap({ texts: [t] }), { png: pngWith(bg, t.fg, t.rects[0]) });

test('paintedColours: opacity applies to everything inside an element, as a group', () => {
  const plain = paintedColours([{ bg: [0, 0, 0, 0], opacity: 1 }], [0, 0, 0, 1], [255, 255, 255, 1]);
  assert.deepEqual(plain.fg.map(Math.round), [0, 0, 0, 1]);
  assert.deepEqual(plain.bg.map(Math.round), [255, 255, 255, 1]);
  // A black-on-white card at 50% opacity over a white page: grey text on white.
  const half = paintedColours([{ bg: [255, 255, 255, 1], opacity: 0.5 }], [0, 0, 0, 1], [255, 255, 255, 1]);
  assert.deepEqual(half.fg.map(Math.round), [128, 128, 128, 1]);
  assert.deepEqual(half.bg.map(Math.round), [255, 255, 255, 1]);
  assert.equal(half.alpha, 0.5);
});

test('contrast: styles and screenshot agree, so the ratio is exact; severity follows the ratio', () => {
  const t = text({ text: 'Last synced', fg: [196, 196, 196, 1], rects: [R(10, 10, 100, 20)] });
  const png = pngWith([255, 255, 255], [196, 196, 196], R(10, 10, 100, 20));
  const { issues, notes } = checkContrast(snap({ texts: [t] }), { png });
  assert.equal(notes.length, 0);
  assert.equal(issues.length, 1);
  assert.equal(issues[0].severity, 'medium');
  assert.equal(issues[0].message, 'Text "Last synced" has contrast 1.74:1 (#c4c4c4 on #ffffff); WCAG AA needs 4.5:1.');
  const invisible = seen(text({ fg: [240, 240, 240, 1] })).issues[0];
  assert.equal(invisible.severity, 'high');
  assert.match(invisible.message, /below 1\.5:1 it is practically invisible/);
  assert.equal(seen(text({ fg: [118, 118, 118, 1] })).issues.length, 0, '#767676 on white is 4.54:1');
  assert.equal(seen(text({ fg: [150, 150, 150, 1], fontSize: 24 })).issues.length, 1, 'large text needs 3:1');
  assert.equal(seen(text({ fg: [130, 130, 130, 1], fontSize: 24 })).issues.length, 0);
  assert.equal(seen(text({ text: '42', fg: [200, 200, 200, 1] })).issues[0].severity, 'low', 'one or two characters');
});

test('contrast: when the screenshot disagrees with the styles, or the background is not one colour, it is a background note', () => {
  const t = text({ text: 'Lane 8', fg: [20, 24, 28, 1], rects: [R(10, 10, 100, 20)] });
  // The styles say white; the pixels show a blue bar drawn there.
  let r = checkContrast(snap({ texts: [t] }), { png: pngWith([31, 95, 139], [20, 24, 28], R(10, 10, 100, 20)) });
  assert.equal(r.issues.length, 0);
  assert.equal(r.notes.length, 1);
  assert.equal(r.notes[0].kind, 'background');
  assert.match(r.notes[0].observed, /^"Lane 8" in #14181c: the styles give #ffffff behind it but the screenshot shows #1f5f8b \(something else is drawn there\)\. Against #1f5f8b in the screenshot that is 2\.\d\d:1; WCAG AA needs 4\.5:1\.$/);
  // Two colours behind it (half the box on a dark panel).
  r = checkContrast(snap({ texts: [t] }), { png: pngWith([255, 255, 255], [20, 24, 28], R(10, 10, 100, 20), { x: 60, w: 300, c: [200, 60, 60] }) });
  assert.equal(r.issues.length, 0);
  assert.match(r.notes[0].observed, /not one colour/);
  // A gradient in the styles: the pixels alone are not enough for a verdict.
  r = checkContrast(snap({ texts: [text({ ...t, unknowable: 'a background image or gradient', fg: [200, 200, 200, 1] })] }), { png: pngWith([255, 255, 255], [200, 200, 200], R(10, 10, 100, 20)) });
  assert.equal(r.issues.length, 0);
  assert.match(r.notes[0].observed, /its colours include a background image or gradient/);
  // Nothing falls short: no note.
  r = checkContrast(snap({ texts: [t] }), { png: pngWith([250, 250, 250], [20, 24, 28], R(10, 10, 100, 20)) });
  assert.equal(r.issues.length + r.notes.length, 0);
});

test('contrast: without a clean reading of the pixels there is never an issue, and a note then gives no ratio', () => {
  const pale = { text: 'Morning 🌱', fg: [255, 255, 255, 1], rects: [R(10, 10, 100, 20)] };
  // White on what the styles call white, but the screenshot shows a dark photo: readable, so nothing at all.
  let r = seen(text(pale), [28, 74, 46]);
  assert.deepEqual([r.issues, r.notes], [[], []]);
  // Only the words without an emoji are read (`clean`): the emoji's own colours are not the background's.
  const png = pngWith([28, 74, 46], [255, 255, 255], R(10, 10, 100, 20), { x: 70, w: 40, c: [250, 240, 200] });
  r = checkContrast(snap({ texts: [text({ ...pale, clean: [R(10, 10, 60, 20)] })] }), { png });
  assert.deepEqual([r.issues, r.notes], [[], []]);
  // No word to read, and no screenshot: a note without a ratio, or nothing.
  r = checkContrast(snap({ texts: [text({ ...pale, clean: [] })] }), { png });
  assert.equal(r.issues.length, 0);
  assert.equal(r.notes.length, 1);
  assert.match(r.notes[0].observed, /^"Morning 🌱": the styles give #ffffff on #ffffff, which falls short of WCAG AA, but its pixels in the screenshot could not be read .* so its contrast was not measured\.$/);
  assert.equal(checkContrast(snap({ texts: [text({ ...pale, clean: [], fg: [17, 17, 17, 1] })] }), { png }).notes.length, 0, 'the styles are fine');
  assert.equal(checkContrast(snap({ texts: [text({ ...pale, clean: [], rects: [R(10, 700, 100, 20)] })] }), { png }).notes.length, 0, 'off the picture');
  assert.equal(checkContrast(snap({ texts: [text(pale)] })).issues.length, 0, 'no screenshot');
  // A filter changes the text's own colour: no ratio either.
  r = checkContrast(snap({ texts: [text({ ...pale, unknowable: 'a filter' })] }), { png: pngWith([250, 250, 250], [180, 180, 180], R(10, 10, 100, 20)) });
  assert.equal(r.issues.length, 0);
  assert.ok(r.notes.every((n) => !/:1/.test(n.observed)), JSON.stringify(r.notes));
  // Text almost the colour of its background is still measured: every pixel is close to the text's colour.
  r = seen(text({ text: 'Removed Bean poles', fg: [180, 185, 190, 1], layers: [{ bg: [198, 203, 208, 1], opacity: 1 }] }), [198, 203, 208]);
  assert.equal(r.issues[0].severity, 'high');
  assert.match(r.issues[0].message, /has contrast 1\.21:1 \(#b4b9be on #c6cbd0\)/);
});

test('contrast: covered, moving, disabled, icon and invisible text is not judged; one issue per colour pair', () => {
  const low = { fg: [200, 200, 200, 1] };
  for (const over of [{ occluded: true }, { moving: true }, { disabled: true }, { icon: true }, { srOnly: true }, { vis: [] }, { fg: [200, 200, 200, 0.05] }]) {
    const r = seen(text({ ...low, ...over }));
    assert.equal(r.issues.length + r.notes.length, 0, JSON.stringify(over));
  }
  const r = checkContrast(snap({ texts: [text({ ...low, text: 'One' }), text({ ...low, el: 5, text: 'Two words' })] }), { png: pngWith([255, 255, 255], low.fg, R(10, 10, 100, 20)) });
  assert.equal(r.issues.length, 1);
  assert.match(r.issues[0].message, /\(2 text runs share this colour pair\)/);
  assert.equal(contrastRatio([118, 118, 118], [255, 255, 255]).toFixed(2), '4.54');
  assert.ok(contrastRatio(suggestColour([200, 200, 200], [255, 255, 255, 1], 4.5).match(/\w\w/g).map((h) => parseInt(h, 16)), [255, 255, 255]) >= 4.5);
});

test('sampleBackground: drops the glyphs and the anti-aliasing, reports uniformity', () => {
  const s = sampleBackground(pngWith([255, 255, 255], [0, 0, 0], R(0, 0, 100, 20)), [R(0, 0, 100, 20)], [0, 0, 0]);
  assert.deepEqual(s.bg.map(Math.round), [255, 255, 255]);
  assert.equal(s.uniform, true);
  assert.equal(sampleBackground(pngWith([255, 255, 255], [0, 0, 0], R(0, 0, 2, 2)), [R(0, 0, 2, 2)], [0, 0, 0]), null, 'too few pixels');
});

test('layout notes: unreachable grouped by cause, covered by layer, sticky and sideways, all without severity or fix', () => {
  const s = snap({
    pageScrolls: false,
    unreachable: [
      { el: 2, kind: 'text', label: 'Search this chat', rect: R(0, -56, 375, 56), cover: null, placed: { el: 4, position: 'absolute', transform: 'matrix(1, 0, 0, 1, 0, -56)', rect: R(0, -56, 375, 56) }, scroller: { el: 3, top: 900, left: 0, rect: R(0, 56, 375, 554) } },
      { el: 5, kind: 'control', label: 'Clear', rect: R(300, -50, 44, 44), cover: null, placed: { el: 4, position: 'absolute', transform: null, rect: R(0, -56, 375, 56) }, scroller: null },
      { el: 6, kind: 'text', label: 'Footer', rect: R(0, 900, 375, 20), cover: null, placed: null, scroller: null },
    ],
    covered: [
      { el: 2, label: 'Alexandra Montgomery-Smith', by: 5, layer: 5, byRect: R(150, 10, 40, 20), rect: R(10, 10, 200, 30), share: 0.4 },
      { el: 6, label: 'Second', by: 5, layer: 5, byRect: R(150, 10, 40, 20), rect: R(10, 40, 200, 30), share: 0.2 },
    ],
    stuck: [{ el: 1, label: 'Delete 1 selected', rect: R(0, 616, 375, 56), transform: 'matrix(1, 0, 0, 1, 0, 61.6)', edges: { top: 'auto', bottom: '0px' }, scroller: { el: 3, rect: R(0, 56, 375, 554), top: 0, max: 764 } }],
    sideways: [{ el: 4, by: 4, rect: R(0, 0, 690, 667), text: 'Menu', position: 'relative', transform: 'matrix(1, 0, 0, 1, 315, 0)' }],
    scroll: { width: 690, height: 667 },
  });
  const notes = layoutNotes(s);
  const by = (k) => notes.filter((n) => n.kind === k);
  assert.equal(by('unreachable').length, 2);
  assert.equal(by('unreachable')[0].observed, '"Search this chat" (and 1 more item) is rendered but not visible, and scrolling did not bring it into view: its box is at x 0, y -56 (375×56px) on a 375×667 screen; it is inside `#track`, placed by transform matrix(1, 0, 0, 1, 0, -56); its scroll view `#clip` is scrolled to 900px down and 0px across.');
  assert.match(by('unreachable')[1].observed, /^"Footer" is rendered but not visible.*the page itself cannot be scrolled \(its overflow is hidden\)/);
  assert.equal(by('unreachable')[1].key, 'unreachable|page');
  // Under a live region: the note names it.
  const [toast] = layoutNotes(snap({ elements: ['#page', '#row', '#toast'].map((x) => ({ selector: x, tag: 'div', text: x === '#toast' ? 'Teal released Undo' : '' })), unreachable: [{ el: 1, kind: 'text', label: 'Turnstone', rect: R(0, 726, 375, 20), cover: 2, live: true, scrolled: true, placed: null, scroller: null }] }));
  assert.equal(toast.observed, '"Turnstone" is under "Teal released Undo" (`#toast`, a live region: a toast or a banner), and scrolling did not bring it clear: its box is at x 0, y 726 (375×20px) on a 375×667 screen.');
  // Under anything else once scrolled into view.
  const [bar] = layoutNotes(snap({ unreachable: [{ el: 2, kind: 'text', label: 'Last row', rect: R(0, 900, 375, 20), cover: 5, live: false, scrolled: true, placed: null, scroller: null }] }));
  assert.match(bar.observed, /^"Last row" is rendered but not visible.*; scrolled as far into view as it goes, `#other` is on top\.$/);
  assert.equal(by('covered').length, 1);
  assert.equal(by('covered')[0].observed, '`#other` is drawn over part of "Alexandra Montgomery-Smith" (and 1 more text) (at 40% of the points tested along its lines).');
  assert.equal(by('sticky')[0].observed, 'The sticky element "Delete 1 selected" (top: auto, bottom: 0px, transform matrix(1, 0, 0, 1, 0, 61.6)) is not in view where it sticks. It sits at y 616 to 672, outside the visible box of `#clip` (y 56 to 610), which is scrolled to 0 of 764px.');
  assert.equal(by('sideways')[0].observed, 'The page can be scrolled sideways (it is 690px wide on a 375px screen). `#track` sticks out 315px past the right edge; `#track` is placed by transform matrix(1, 0, 0, 1, 315, 0).');
  for (const n of notes) {
    assert.equal(n.severity, undefined);
    assert.equal(n.fix, undefined);
  }
});

test('runLayoutChecks: each exact check and note can be switched off; data-screensweep-ignore drops an item for one check or all', () => {
  const cut = text({ rects: [R(10, 10, 300, 20)], blockBox: R(10, 10, 150, 20), blockPad: R(10, 10, 150, 20), clipX: clip(R(10, 10, 150, 20)), fg: [200, 200, 200, 1] });
  const s = snap({ texts: [cut], interactives: [control({ rect: R(0, 0, 10, 10) })], stuck: [{ el: 1, label: 'Bar', rect: R(0, 700, 10, 10), transform: null, edges: { top: 'auto', bottom: '0px' }, scroller: null }] });
  const c = defaults();
  const png = pngWith([255, 255, 255], cut.fg, R(10, 10, 300, 20));
  let r = runLayoutChecks(s, c, { png });
  assert.deepEqual(r.issues.map((i) => i.check).sort(), ['contrast', 'overflow', 'tap-target']);
  assert.deepEqual(r.notes.map((n) => n.kind), ['sticky']);
  c.checks = { ...c.checks, overflow: false, contrast: false, sticky: false };
  r = runLayoutChecks(s, c);
  assert.deepEqual(r.issues.map((i) => i.check), ['tap-target']);
  assert.equal(r.notes.length, 0);
  r = runLayoutChecks(snap({ texts: [{ ...cut, ignore: ['overflow'] }] }), defaults(), { png });
  assert.deepEqual(r.issues.map((i) => i.check), ['contrast']);
  r = runLayoutChecks(snap({ texts: [{ ...cut, ignore: [] }] }), defaults(), { png });
  assert.equal(r.issues.length, 0);
  r = runLayoutChecks(snap({ stuck: [{ el: 1, label: 'Bar', rect: R(0, 700, 10, 10), transform: null, edges: { top: 'auto', bottom: '0px' }, scroller: null, ignore: ['sticky'] }] }), defaults());
  assert.equal(r.notes.length, 0);
});

test('console-error: console.error, uncaught errors and failed loads are high; repeats are one issue', () => {
  const r = consoleIssues([
    { type: 'console', text: 'Failed to load avatar for user 42', location: 'http://x/app.js:10' },
    { type: 'console', text: 'Failed to load avatar for user 42', location: 'http://x/app.js:10' },
    { type: 'pageerror', text: 'TypeError: x is undefined', location: 'http://x/app.js:20:5' },
    { type: 'load', text: 'Page returned HTTP 404' },
  ]);
  assert.equal(r.length, 3);
  assert.ok(r.every((i) => i.severity === 'high'));
  assert.equal(r[0].message, 'console.error: Failed to load avatar for user 42');
  assert.match(r[1].fix, /thrown at http:\/\/x\/app\.js:20:5/);
  assert.equal(r[2].message, 'Page returned HTTP 404');
});

test('ref names an element by testID, id or label when it has one, else by its words and selector', () => {
  const s = snap({ ids: ['[data-testid="save"]', '#name', 'div > div', 'div > span'] });
  s.elements[2].text = 'New post';
  s.elements[2].role = 'link';
  assert.equal(ref(s, 0), '`[data-testid="save"]`');
  assert.equal(ref(s, 1), '`#name`');
  assert.equal(ref(s, 2), 'the link "New post" (`div > div`)');
  assert.equal(ref(s, 3), '`div > span`');
  assert.equal(ref(s, 99), '`?`');
});
