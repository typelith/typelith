// The UiEvents packet T0 publishes, read by Segments.poll through the generated reader. The bytes are a
// whole event block crates/lapis segments/channel.rs pins (ui_events_round_trip_full_slot_and_chunking): a 53-bit target
// (generation 2^29 - 1), an animation completion and a slot filled exactly.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Segments } from '../../dist/host/protocol/segments.js';

function block() {
  const bytes = readFileSync(new URL('ui-events.bin', import.meta.url));
  const buffer = new SharedArrayBuffer(bytes.length);
  new Uint8Array(buffer).set(bytes);
  return buffer;
}

test('poll reads every UiEvents record in place and releases the slot', () => {
  const buffer = block();
  const control = new Uint32Array(buffer, 0, 1);
  assert.equal(control[0], 2, 'the Rust writer left the slot READY');
  const segments = new Segments({ eventBuffer: () => buffer, pollEventSegment: () => 3 }, () => {});
  const out = new Float64Array(36);
  assert.equal(segments.poll(out), 3);
  assert.deepEqual([...out.subarray(0, 6)], [3, 2 ** 53 - 1, 7, 1, -0.5, 1e300]);
  // The pointer sample rides on every row (pressure 0.65 of a stylus, pointer 17)
  assert.deepEqual([...out.subarray(6, 12)], [Math.fround(0.65), 3.5, 1, 2, 17, 2]);
  assert.deepEqual([...out.subarray(12, 15)], [2, 16777217, 7]);
  assert.ok(Number.isNaN(out[17]));
  assert.deepEqual([...out.subarray(24, 28)], [5, 33554434, 7, 3]);
  assert.equal(control[0], 0, 'released');
});

test('a packet of another schema version or a count mismatch is refused, and the slot is still released', () => {
  const stale = block();
  new Uint32Array(stale)[17] ^= 1; // header word 1 (version) after the 64-byte control line
  assert.throws(() => new Segments({ eventBuffer: () => stale, pollEventSegment: () => 3 }, () => {}).poll(new Float64Array(36)), RangeError);
  assert.equal(new Uint32Array(stale)[0], 0);
  const short = block();
  assert.throws(() => new Segments({ eventBuffer: () => short, pollEventSegment: () => 2 }, () => {}).poll(new Float64Array(36)), /invalid event segment/);
});
