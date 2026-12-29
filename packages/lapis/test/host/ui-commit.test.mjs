// The UiCommit packet the Lapis host writes (generated writer) and the Rust reader applies. The first test
// pins the bytes of one commit (crates/lapis segments/channel.rs applies_the_typescript_writer_fixture reads them);
// the second fills a slot to its capacity and checks the transaction continues in the next chunk.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { Segments } from '../../dist/host/protocol/segments.js';
import { UiCommitReader, writeUiCommit } from '../../dist/host/protocol/ui-commit.gen.js';
import { AccessibleNode } from '../../dist/a11y/tree.js';
import { loadNative } from './load-native.mjs';

await loadNative();
const { sendRecord } = await import('../../dist/host/native/native-a11y.js');

function host() {
  const buffer = new SharedArrayBuffer(64 + 65536);
  const chunks = [];
  return {
    chunks,
    uiCommitBuffer: () => buffer,
    flushChunk(id, index, last) {
      chunks.push({ id, index, last, bytes: new Uint8Array(buffer.slice(0, 64 + new Uint32Array(buffer, 64, 8)[7])), commit: new UiCommitReader(buffer.slice(0)) });
      Atomics.store(new Int32Array(buffer, 0, 1), 0, 0);
    },
  };
}

test('one commit: insert, mask, a scalar style and WTF-8 text, as the Rust reader expects', () => {
  const h = host();
  const segments = new Segments(h, () => {});
  const [parent, child, text] = [16777217, 16777218, 16777219];
  segments.insert(parent, child, 0);
  segments.mask(child, 5);
  segments.style(child, 3, 1, 1.5);
  segments.text(text, '中文😀\ud800');
  segments.flushMutations();
  assert.equal(h.chunks.length, 1);
  const { id, index, last, bytes, commit } = h.chunks[0];
  assert.deepEqual([id, index, last], [0, 0, true]);
  assert.deepEqual([commit.handles.length, commit.operations.length, commit.styles.length, commit.strings.count], [3, 4, 1, 1]);
  assert.equal(commit.handles.node(1), child);
  assert.equal(commit.styles.value(0), 1.5);
  const file = new URL('ui-commit.bin', import.meta.url);
  if (process.env.LITH_UPDATE_GOLDEN === "1") writeFileSync(file, bytes);
  assert.deepEqual(bytes, new Uint8Array(readFileSync(file)));
});

test('a long transaction fills each slot and continues in the next chunk of the same transaction', () => {
  const h = host();
  const segments = new Segments(h, () => {});
  for (let i = 0; i < 6000; i++) segments.mask(16777217 + (i % 4000), i);
  segments.flushMutations();
  assert.ok(h.chunks.length >= 2);
  assert.ok(h.chunks.every(c => c.id === 0), 'one transaction');
  assert.deepEqual(h.chunks.map(c => c.index), h.chunks.map((_, i) => i));
  assert.deepEqual(h.chunks.map(c => c.last), h.chunks.map((_, i) => i === h.chunks.length - 1));
  assert.ok(h.chunks.slice(0, -1).every(c => c.bytes.length > 65536 - 64), 'a non-final chunk fills its slot');
  assert.equal(h.chunks.reduce((n, c) => n + c.commit.operations.length, 0), 6000);
});

/** The strings of the transactions, as segments/channel.rs joins them. */
function joined(chunks) {
  const all = [];
  let open = 0;
  for (const { last, commit } of chunks) {
    assert.ok(!open || commit.strings.count > 0);
    for (let i = 0; i < commit.strings.count; i++) {
      // Whole characters in each piece, so that decoding it alone loses nothing
      const s = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(new Uint8Array(commit.strings.item(i)));
      if (open && i === 0) all[all.length - 1] += s; else all.push(s);
    }
    open = commit.open;
    assert.ok(!(open && last));
  }
  return all;
}

test('a string that fills its packet continues in the next one, whatever row it belongs to', () => {
  const h = host();
  const segments = new Segments(h, () => {});
  const [field, text] = [16777217, 16777218];
  const long = (tag, n) => tag + '😀中a'.repeat(n);
  // Different lengths of one prefix put the cuts at every offset within a character.
  for (const pad of ['', 'x', 'xx', 'xxx']) {
    h.chunks.length = 0;
    const content = pad + long('content', 20000), key = long('key', 9000), value = long('value', 12000), name = long('name', 8000);
    segments.mask(field, 1);
    segments.text(text, content);
    for (let i = 0; i < 3000; i++) segments.mask(text, i); // packets that end between strings (send(false))
    segments.text(text, 'short');
    segments.queueEdit(5, field, 0, 0, 0, 0, 0, 0, key, value);
    segments.semanticText(5, name);
    segments.flushMutations();
    const { chunks } = h;
    assert.ok(chunks.some(c => c.commit.open) && chunks.some(c => !c.commit.open && !c.last));
    assert.ok(chunks.every((c, i) => c.id === chunks[0].id && c.index === i && c.last === (i === chunks.length - 1)));
    assert.ok(chunks.every(c => !c.commit.open || c.bytes.length > 65536 - 64), 'an open packet is full');
    assert.deepEqual(joined(chunks), [content, 'short', key, value, name]);
    const rows = section => chunks.flatMap(c => Array.from({ length: c.commit[section].length }, (_, i) => [c.commit, c.commit[section], i]));
    assert.deepEqual(rows('operations').filter(([, r, i]) => r.kind(i) === 3).map(([c, r, i]) => [c.handles.node(r.target(i)), r.argument(i)]),
      [[text, 0], [text, 1]]);
    assert.deepEqual(rows('editCommands').map(([, r, i]) => [r.target(i), r.key(i), r.value(i)]), [[field, 2, 3]]);
    assert.deepEqual(rows('semantics').map(([, r, i]) => [r.kind(i), r.auxiliary(i)]), [[5, 4]]);
  }
  // Indices start again with each transaction; keyboard traits and filters each flush their own.
  h.chunks.length = 0;
  const rule = 'x'.repeat(70000);
  segments.traits(field, ['passwordRules', rule, 'type', 'password']);
  const at = h.chunks.length;
  segments.configure(field, false, false, false, false, [{ kind: 'mask', pattern: rule }], 20);
  assert.deepEqual(joined(h.chunks.slice(0, at)), ['passwordRules', rule, 'type', 'password']);
  assert.deepEqual(joined(h.chunks.slice(at)).map(s => s.length), ['mask\x1f'.length + rule.length]);
  assert.ok(at > 1 && h.chunks.length > at + 1);
});

// Rows are [kind, auxiliary, value]; kinds are SemanticsKind (crates/lapis segments/protocol.rs), whose reader test is
// segments/channel.rs semantics_rows_build_records_and_a_bad_row_abandons_the_commit.
test('a semantics record sends its fields as typed rows; only text goes through the string table', () => {
  const h = host();
  const segments = new Segments(h, () => {});
  const [root, node, gone] = [16777217, 16777218, 33554435];
  const record = new AccessibleNode(node);
  Object.assign(record, {
    platformRole: 'Slider', name: '音量', value: '', focusable: true, checked: 'mixed', pressed: false, level: -1, setsize: 2.5, valueNow: -0.5,
    current: 'other', orientation: 'diagonal', hasPopup: 'dialog', controls: [root, node], errorMessage: [root, node], keyShortcuts: '',
    actions: ['focus', 'replaceSelectedText'], children: [root],
  });
  segments.beginSemantics(root, node, true, [gone]);
  sendRecord(segments, record);
  segments.flushMutations();
  segments.beginSemantics(root, 0, false, []);
  segments.flushMutations();
  const rows = h.chunks.map(({ commit: { semantics } }) =>
    Array.from({ length: semantics.length }, (_, i) => [semantics.kind(i), semantics.auxiliary(i), semantics.value(i)]));
  assert.deepEqual(rows, [[
    [1, 1, root], [2, 0, node], [3, 0, gone], [4, 0, node], [5, 1, 0], [7, 2, 0], [12, 0, 4], [13, 0, 2], [14, 0, 0], [17, 0, 2], [18, 0, -0.5],
    [21, 0, 0], [23, 0, 4], [24, 0, 2 + 2 ** 17], [25, 0, root], [25, 0, node], [28, 0, root], [30, 0, root],
  ], [[1, 0, root]]]);
  assert.deepEqual([0, 1, 2].map(i => Buffer.from(h.chunks[0].commit.strings.item(i)).toString()), ['Slider', '音量', '']);
});

test('a writer that throws gives the slot back; a slot another writer holds stays busy', () => {
  const packet = { transaction: 1, chunk: 0, last: 1, open: 0, handles: [], operations: [], styles: [], semantics: [], editCommands: [], strings: { ends: [0], bytes: new Uint8Array() }, exitLeases: [], palettes: [], paletteValues: new Float64Array() };
  const buffer = new SharedArrayBuffer(4096);
  const control = new Int32Array(buffer, 0, 1);
  const cancelled = () => { throw new Error('cancelled'); };
  const early = Object.defineProperty({ ...packet }, 'handles', { get: cancelled });
  const late = { ...packet, strings: { ends: [0], get bytes() { return cancelled(); } } };
  for (const bad of [early, late]) {
    assert.throws(() => writeUiCommit(buffer, bad), /cancelled/);
    assert.equal(control[0], 0);
  }
  assert.throws(() => writeUiCommit(buffer, { ...packet, handles: new Array(4096).fill(0) }), RangeError);
  assert.equal(control[0], 0);
  control[0] = 1;
  assert.throws(() => writeUiCommit(buffer, packet), /busy/);
  assert.equal(control[0], 1);
  control[0] = 0;
  writeUiCommit(buffer, packet);
  assert.equal(control[0], 2);
});
