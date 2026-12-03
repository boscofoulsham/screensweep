import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildStates } from '../src/states.js';

test('default matrix is 2 schemes × 2 viewports × 2 text sizes', () => {
  const s = buildStates();
  assert.equal(s.length, 8);
  assert.equal(s[0].id, 'light/small/default-text');
  assert.deepEqual(s[0].viewport, { width: 375, height: 667 });
  assert.equal(s.find((x) => x.id === 'dark/large/large-text').largeText, true);
});

test('--states tokens limit each axis independently', () => {
  assert.deepEqual(buildStates({ filter: ['dark'] }).map((s) => s.id), [
    'dark/small/default-text',
    'dark/small/large-text',
    'dark/large/default-text',
    'dark/large/large-text',
  ]);
  assert.deepEqual(buildStates({ filter: ['light', 'small', 'large-text'] }).map((s) => s.id), ['light/small/large-text']);
  assert.deepEqual(buildStates({ filter: ['dark/large/default-text'] }).map((s) => s.id), ['dark/large/default-text']);
  assert.equal(buildStates({ filter: ['light', 'dark/large/large-text'] }).length, 5);
});

test('unknown tokens are usage errors', () => {
  assert.throws(() => buildStates({ filter: ['purple'] }), /Unknown state "purple"/);
  assert.throws(() => buildStates({ filter: ['dark/huge/large-text'] }), /Unknown state id/);
});

test('custom viewports become tokens', () => {
  const s = buildStates({ viewports: { tablet: { width: 768, height: 1024 } }, filter: ['tablet', 'light', 'default-text'] });
  assert.deepEqual(s.map((x) => x.id), ['light/tablet/default-text']);
});
