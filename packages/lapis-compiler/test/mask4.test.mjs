// @lith-internals
// The fourth conflict-mask word. Typography families allocate their conflict bits here (from bit 0), so the compiler's
// merge, conflict units, Web declarations and table serialization must all treat mask4 like the other three words.
import test from 'node:test';
import assert from 'node:assert/strict';
import { BIT4, FIELDS, StyleRegistry, emptyProps, mergeProps, onlyBit, propertyBits, serialize } from '../dist/lapis-compiler/src/style.js';
import { tableRecords } from './support/style-table.mjs';

// A probe bit stands in for a family field until the first family claims a real mask4 bit.
function withProbe(fn) {
  const name = '__probe4';
  BIT4[name] = 29;
  try { return fn(name); } finally { delete BIT4[name]; }
}

const M4 = FIELDS.indexOf('mask4');
test('mask4 is a record field and serializes with the record', () => {
  const p = emptyProps();
  p.mask4 = (1 << 29) >>> 0;
  assert.equal(serialize(p)[M4], p.mask4);
});

test('a mask4 bit is a conflict unit of its own', () => withProbe((name) => {
  const p = emptyProps();
  p.mask4 = (1 << 29) >>> 0;
  p.mask3 = 1;
  assert.ok(propertyBits(p).includes(name));
  const only = onlyBit(p, name);
  assert.equal(only.mask4, (1 << 29) >>> 0);
  assert.equal(only.mask3, 0);
  // Another unit leaves mask4 empty.
  const other = propertyBits(p).find((bit) => bit !== name);
  assert.equal(onlyBit(p, other).mask4, 0);
}));

test('merge ORs mask4 like the other words', () => {
  const dst = emptyProps();
  dst.mask4 = 1;
  const src = emptyProps();
  src.mask4 = (1 << 31) >>> 0;
  mergeProps(dst, src);
  assert.equal(dst.mask4, ((1 << 31) | 1) >>> 0);
});

test('a record that only sets mask4 is written to the table', () => {
  const reg = new StyleRegistry();
  const id = reg.styleOf('flex');
  assert.equal(tableRecords(reg, id)[0].props.mask4, 0);
  reg.styles[id].recs[0].props.mask4 = 1;
  const [record, ...more] = tableRecords(reg, id);
  assert.deepEqual([record.props.mask4, more.length], [1, 0]);
});
