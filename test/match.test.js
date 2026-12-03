import { test } from 'node:test';
import assert from 'node:assert/strict';
import { textMatches, wordRegExp } from '../src/drivers/web.js';

test('expect matches whole words, case-sensitively, by default', () => {
  const t = { text: 'Vegetarian' };
  assert.equal(textMatches(t, 'Diet: Vegetarian'), true);
  assert.equal(textMatches(t, 'Set vegetarian'), false, 'a button label in lower case must not satisfy it');
  assert.equal(textMatches(t, 'Vegetarians welcome'), false, 'part of a longer word does not count');
  assert.equal(textMatches({ text: 'Sam Taylor' }, 'Saved: Sam   Taylor.'), true, 'whitespace is normalised');
  assert.equal(textMatches({ text: '£3.20' }, 'Now £3.20!'), true, 'regex characters are escaped');
  assert.ok(wordRegExp('a+b').test('x a+b y'));
});

test('match: "exact" and "substring" are opt-in', () => {
  assert.equal(textMatches({ text: 'Saved', match: 'exact' }, 'Saved'), true);
  assert.equal(textMatches({ text: 'Saved', match: 'exact' }, 'Saved!'), false);
  assert.equal(textMatches({ text: 'vegetarian', match: 'substring' }, 'Set Vegetarian option'), true);
});
