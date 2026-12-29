import assert from 'node:assert/strict';
import test from 'node:test';
import { members, structs } from '../../../../tools/lapis/ui-wire.mjs';

test('the brace in /// dragListener={false} does not close GestureFlag', () => {
  const flags = members('GestureFlag');
  assert.equal(flags.Elastic, 32);
  assert.equal(flags.Disarmed, 64);
  assert.equal(Object.hasOwn(flags, 'Arm'), false);
  assert.equal(members('GestureAction').Arm, 3);
});

test('SAB aliases preserve the Rust field names and layout', () => {
  assert.deepEqual(structs.get('ValuePresented'), [
    ['vid', 'u32'], ['flags', 'u32'], ['seq', 'u32'], ['reserved', 'u32'],
    ['value', 'f64'], ['velocity', 'f64'],
  ]);
});
