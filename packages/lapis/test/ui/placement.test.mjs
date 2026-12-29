// @lith-internals
// placeBox and placeArrow, the Web twins of crates/lapis/src/anchor.rs: the same table of cases runs on both sides.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fitLength, placeArrow, placeBox } from '../../dist/host/protocol/contract.js';

const table = JSON.parse(readFileSync(new URL('../../../../crates/lapis/tests/placement-cases.json', import.meta.url), 'utf8'));
const box = ([x, y, width, height]) => ({ x, y, width, height });
for (const c of table.boxes) test('placeBox: ' + c.name, () => {
  const { side, align, offset, padding, flip = true, shift = true, fit = false } = c, placement = { side, align, offset, padding, flip, shift, fit };
  const { x, y, side: placed } = placeBox(box(c.target), ...c.size, ...c.window, placement);
  assert.deepEqual({ at: [x, y], placed }, { at: c.at, placed: c.placed });
  if (fit) assert.equal(fitLength(box(c.target), ...c.window, placement), c.limit);
});
for (const c of table.arrows) test('placeArrow: ' + c.name, () => {
  const { x, y } = placeArrow(box(c.floating), box(c.target), c.side, c.radii, c.size, c.extent);
  assert.deepEqual([x, y], c.at);
});
