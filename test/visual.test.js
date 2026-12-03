import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { PNG } from 'pngjs';
import { cropWithBox, diffPngs, diffBounds, framesMatch, readPng, writePng } from '../src/visual.js';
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
