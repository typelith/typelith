import assert from 'node:assert/strict';
import { UiCommitReader } from '../../dist/host/protocol/ui-commit.gen.js';

export const created = [];
export const calls = [];
export class LapisCompositor {
  bindBack() {}
  setDark(dark) { this.dark = dark; }
  expectedAnchors = [];
  valueCreate(value, flags) { calls.push(['value', value, flags]); return 42; }
  addCalc(...terms) { calls.push(['calc', ...terms]); return 17; }

  // Consume the actual UiCommit packets Segments writes (generated reader), including
  // generation-bearing handles and the f64 payload of each scalar style.
  buffer = new SharedArrayBuffer(64 + 65536);
  uiCommitBuffer() { return this.buffer; }
  flushChunk(id, index, last) {
    const words = new Uint32Array(this.buffer);
    assert.equal(Atomics.compareExchange(words, 0, 2, 3), 2);
    const commit = new UiCommitReader(this.buffer);
    assert.deepEqual([commit.transaction, commit.chunk, commit.last], [id, index, Number(last)]);
    const { handles, operations: rows, styles } = commit;
    const handle = i => {
      const h = handles.node(i);
      assert.ok(this.valid(h));
      return h;
    };
    for (let i = 0; i < rows.length; i++) {
      const op = rows.kind(i), node = handle(rows.target(i)), arg = rows.argument(i);
      if (op === 1) {
        const anchor = this.expectedAnchors.shift();
        if (anchor === undefined) assert.equal(rows.auxiliary(i), 0xffffffff);
        else assert.equal(handle(rows.auxiliary(i)), anchor);
        const child = handle(arg), previous = this.parent(child);
        if (previous) this.row(previous).children = this.row(previous).children.filter(h => h !== child);
        const children = this.row(node).children;
        const at = anchor === undefined ? children.length : children.indexOf(anchor);
        assert.ok(at >= 0);
        children.splice(at, 0, child);
        this.row(child).parent = node;
      } else if (op === 2) {
        this.row(node).mask = arg;
      } else if (op === 4) {
        calls.push(['style', node, styles.property(arg), styles.mode(arg), styles.value(arg)]);
      } else assert.fail('unexpected mutation ' + op);
    }
    Atomics.store(words, 0, 0);
  }

  rows = [];
  free = [];
  row(h) { return this.rows[h & 0xffffff]; }
  createElement(kind) {
    const slot = this.free.pop() ?? (this.rows.length || 1);
    const generation = this.rows[slot]?.generation ?? 1;
    this.rows[slot] = { generation, kind, children: [], parent: 0, state: 0, mask: 0 };
    return slot + generation * 0x1000000;
  }
  createText() { return this.createElement(3); }
  valid(h) { return !!h && this.row(h)?.kind > 0 && this.row(h).generation === Math.floor(h / 0x1000000); }
  kind(h) { return this.row(h).kind; }
  parent(h) { return this.row(h).parent; }
  firstChild(h) { return this.row(h).children[0] ?? 0; }
  nextSibling(h) {
    const parent = this.parent(h);
    if (!parent) return 0;
    const children = this.row(parent).children;
    return children[children.indexOf(h) + 1] ?? 0;
  }
  removeNode(h) {
    const row = this.row(h);
    for (const child of [...row.children]) this.removeNode(child);
    if (row.parent) {
      const parent = this.row(row.parent);
      parent.children = parent.children.filter(c => c !== h);
    }
    row.kind = row.mask = 0;
    row.generation++;
    this.free.push(h & 0xffffff);
  }
  stateBits(h) { return this.row(h).state; }
  setStateBits(h, mask, bits) { this.row(h).state = (this.row(h).state & ~mask) | bits; }
  liveCount() { return this.rows.filter(r => r.kind).length; }
  stop() { this.rows.length = this.free.length = 0; }
}

export let hotReloadCallback;
export function onHotReload(fn) {
  hotReloadCallback = fn;
}

export function createLapisHost() {
  const host = new LapisCompositor();
  created.push(host);
  calls.push(['host']);
  return host;
}
