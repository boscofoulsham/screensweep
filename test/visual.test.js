import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { PNG } from 'pngjs';
import { cropWithBox, inPicture, markOffscreen, diffPngs, diffBounds, framesMatch, readPng, writePng } from '../src/visual.js';
import { tmpDir } from './helpers.js';

function solid(w, h, [r, g, b]) {
  const p = new PNG({ width: w, height: h });
  for (let i = 0; i < w * h; i++) p.data.set([r, g, b, 255], i * 4);
  return p;
}

test('identical images do not differ; changed pixels are counted and located', () => {
  const a = solid(50, 40, [255, 255, 255]);
  const b = solid(50, 40, [255, 255, 255]);
  assert.equal(diffPngs(a, b).diffPixels, 0);
  for (let y = 10; y < 20; y++) for (let x = 5; x < 15; x++) b.data.set([0, 0, 0, 255], (y * 50 + x) * 4);
  const d = diffPngs(a, b);
  assert.equal(d.diffPixels, 100);
  assert.equal(d.ratio, 100 / 2000);
  assert.deepEqual(diffBounds(d.diffPng), { x: 5, y: 10, w: 10, h: 10 });
  assert.equal(framesMatch(a, b), false);
  assert.equal(framesMatch(a, a), true);
});

test('size changes are reported instead of diffed', () => {
  const d = diffPngs(solid(10, 10, [0, 0, 0]), solid(10, 12, [0, 0, 0]));
  assert.equal(d.sizeChanged, true);
  assert.deepEqual(d.to, [10, 12]);
});

test('crops include padding, respect the scale factor and draw a red box', () => {
  const img = solid(200, 200, [255, 255, 255]);
  const c = cropWithBox(img, { x: 50, y: 50, w: 20, h: 10 }, { pad: 10 });
  assert.equal(c.width, 40);
  assert.equal(c.height, 30);
  const px = (x, y) => [...c.data.slice((y * c.width + x) * 4, (y * c.width + x) * 4 + 3)];
  assert.deepEqual(px(8, 15), [230, 0, 60]); // left edge of the box
  assert.deepEqual(px(20, 15), [255, 255, 255]); // inside stays untouched
  const c2 = cropWithBox(solid(400, 400, [255, 255, 255]), { x: 50, y: 50, w: 20, h: 10 }, { pad: 10, scale: 2 });
  assert.equal(c2.width, 80);
  const edge = cropWithBox(img, { x: 190, y: 190, w: 50, h: 50 }, { pad: 10 });
  assert.ok(edge.width >= 1 && edge.width <= 20);
});

test('PNG round trip through disk', () => {
  const f = path.join(tmpDir(), 'a', 'b.png');
  writePng(f, solid(3, 2, [1, 2, 3]));
  const back = readPng(f);
  assert.equal(back.width, 3);
  assert.deepEqual([...back.data.slice(0, 3)], [1, 2, 3]);
});

test('something off the screen gets the screen with an arrow at the nearest edge, not an empty strip', () => {
  const img = solid(375, 667, [255, 255, 255]);
  assert.equal(inPicture(img, { x: 16, y: 600, w: 300, h: 44 }), true);
  assert.equal(inPicture(img, { x: 16, y: 660, w: 300, h: 44 }), false, 'only 7 px of it');
  assert.equal(inPicture(img, { x: 16, y: 660, w: 300, h: 6 }), true, 'small, but all of it');
  assert.equal(inPicture(img, { x: 375, y: 100, w: 375, h: 100 }), false);
  assert.equal(inPicture(img, { x: 10, y: 10, w: 0, h: 20 }), false);
  assert.equal(inPicture(solid(750, 1334, [255, 255, 255]), { x: 16, y: 600, w: 300, h: 44 }, 2), true, 'CSS px, whatever the scale');
  const red = (p) => {
    const at = [];
    for (let y = 0; y < p.height; y++) for (let x = 0; x < p.width; x++) if (p.data[(y * p.width + x) * 4 + 1] === 0) at.push([x, y]);
    const [xs, ys] = [at.map((a) => a[0]), at.map((a) => a[1])];
    return [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  };
  // [x from, x to, y from, y to] of the arrow: a sheet below, a header above, a page to the right, a drawer to the left.
  assert.deepEqual(red(markOffscreen(img, { x: 100, y: 708, w: 175, h: 200 })), [174, 202, 639, 666]);
  assert.deepEqual(red(markOffscreen(img, { x: 0, y: -56, w: 375, h: 56 })), [174, 202, 0, 27]);
  assert.deepEqual(red(markOffscreen(img, { x: 375, y: 56, w: 375, h: 600 })), [347, 374, 342, 370]);
  assert.deepEqual(red(markOffscreen(img, { x: -280, y: 0, w: 280, h: 667 })), [0, 27, 320, 348]);
  // A long page is cut to one screen around it.
  const tall = markOffscreen(solid(375, 5000, [255, 255, 255]), { x: 400, y: 3000, w: 100, h: 20 });
  assert.deepEqual([tall.width, tall.height, red(tall)[1]], [375, 932, 374]);
});
