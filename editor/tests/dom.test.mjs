import test from 'node:test';
import assert from 'node:assert/strict';
import { append } from '../src/dom.js';

test('append skips null, undefined and false instead of writing them as text', () => {
  let got;
  const el = { append: (...c) => { got = c; } };
  append(el, 'a', null, undefined, false, ['b', null], 'c');
  assert.deepEqual(got, ['a', 'b', 'c']);
});
