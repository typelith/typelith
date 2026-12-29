// Every component of the gallery is drawn as it was recorded, pixel by pixel, in light and in dark, and says the same to a screen
// reader. A picture that should have changed is recorded again: golden.mjs.
import { before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { build, draw, expected, names, out } from './golden.mjs';

describe('the gallery', { concurrency: 4, skip: process.platform !== 'linux' && 'Linux only' }, () => {
  before(build);
  const recorded = expected();
  test('every sample has a record, every record a sample', () => { assert.deepEqual(Object.keys(recorded), names); });
  for (const name of names) test(name, async () => {
    const { tree, ...pictures } = await draw(name);
    const changed = Object.keys(pictures).filter(scheme => pictures[scheme] !== recorded[name]?.[scheme]);
    assert.deepEqual(tree, recorded[name]?.tree, `${name}: another accessibility tree${changed.length ? `, and another ${changed.join(' and ')} picture` : ''}`);
    assert.ok(changed.length === 0, changed.map(scheme => `${name}, ${scheme}: another picture, see ${join(out, `${name}-${scheme}.png`)}`).join('\n'));
  });
});
