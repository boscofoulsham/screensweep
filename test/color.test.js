import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseColor, contrastRatio, blend, effectiveBackground, isLargeText, toHex, luminance } from '../src/color.js';

test('parseColor handles rgb, rgba and the space syntax', () => {
  assert.deepEqual(parseColor('rgb(1, 2, 3)'), [1, 2, 3, 1]);
  assert.deepEqual(parseColor('rgba(10, 20, 30, 0.5)'), [10, 20, 30, 0.5]);
  assert.deepEqual(parseColor('rgb(10 20 30 / 50%)'), [10, 20, 30, 0.5]);
  assert.deepEqual(parseColor([1, 2, 3, 1]), [1, 2, 3, 1]);
  assert.equal(parseColor('oklch(0.5 0.1 200)'), null);
});

test('contrast ratio matches WCAG reference values', () => {
  assert.equal(contrastRatio([0, 0, 0], [255, 255, 255]).toFixed(1), '21.0');
  assert.equal(contrastRatio([255, 255, 255], [255, 255, 255]), 1);
  // #767676 on white is the classic "just passes AA" grey (4.54:1).
  assert.equal(contrastRatio([0x76, 0x76, 0x76], [255, 255, 255]).toFixed(2), '4.54');
  assert.ok(luminance([255, 255, 255]) > 0.99);
});

test('blend and effective background composite translucent layers', () => {
  assert.deepEqual(blend([0, 0, 0, 0.5], [255, 255, 255, 1]).map(Math.round), [128, 128, 128, 1]);
  assert.deepEqual(blend([0, 0, 0, 0], [0, 0, 0, 0]), [0, 0, 0, 0]);
  // innermost first: a half-transparent black card on a red page over a white canvas.
  const bg = effectiveBackground([[0, 0, 0, 0.5], [255, 0, 0, 1]], [255, 255, 255, 1]);
  assert.deepEqual(bg.map(Math.round), [128, 0, 0, 1]);
  assert.deepEqual(effectiveBackground([], [18, 18, 18, 1]), [18, 18, 18, 1]);
});

test('large text thresholds follow WCAG (24px, or 18.66px bold)', () => {
  assert.equal(isLargeText(24, 400), true);
  assert.equal(isLargeText(19, 700), true);
  assert.equal(isLargeText(19, 400), false);
  assert.equal(isLargeText(16, 700), false);
  assert.equal(toHex([255, 0, 16]), '#ff0010');
});
