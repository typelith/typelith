import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';
import { posix } from 'node:path';
import { test } from 'node:test';
import * as ts from '../../../tools/lib/typescript.mjs';
import { generateModulesDts } from '../../../tools/codegen/gen-dts.mjs';

function loadStdTs(relPath, mocks) {
  const fullPath = new URL('../../std/src/' + relPath, import.meta.url);
  const src = readFileSync(fullPath, 'utf8').replace(/@internal\s*/g, '');
  const { outputText } = ts.transpile(src, { fileName: relPath, module: ts.ModuleKind.CommonJS });
  const exports = {};
  const module = { exports };
  const ctx = createContext({
    exports,
    module,
    require(id) {
      const seen = id.startsWith('.') ? posix.join(posix.dirname(relPath), id) : id; // mocks are named by their path in src
      if (Object.hasOwn(mocks, seen)) return mocks[seen];
      if (seen === 'values/platform.js') return loadStdTs('values/platform.ts', {}); // the base class of platform objects is the real one
      throw new Error(`Unmocked import ${id} in ${relPath}`);
    },
    Number,
    String,
    Boolean,
    Object,
    Array,
    Promise,
    Uint8Array,
    Uint32Array,
    Error,
    TypeError,
    RangeError,
    Symbol,
    Math,
  });
  runInContext(outputText, ctx, { filename: relPath });
  return module.exports;
}

test('std declarations expose the public worker API with global Promise', async () => {
  const declarations = await generateModulesDts();
  const worker = declarations.split('declare module "lith:worker" {')[1];
  assert.ok(worker);
  assert.match(worker, /constructor\(filename: URL, options\?: WorkerOptions\);/);
  assert.match(worker, /terminate\(\): Promise<number>;/);
  assert.doesNotMatch(worker, /constructor\(entry: number|__lithWorkerEntry|\.\.\/promise\.js/);
});

test('editor declarations retain all re-exported glob signatures and the Web File base', async () => {
  const declarations = await generateModulesDts();
  const fs = declarations.match(/declare module "lith:fs" \{([\s\S]*?)\n\}/)?.[1];
  assert.ok(fs);
  assert.match(fs, /export class FsFile extends File \{/);
  assert.match(fs, /export interface GlobOptions \{/);
  const ast = ts.parse('fs.d.ts', fs);
  const returns = name => ast.statements
    .filter(node => ts.isFunctionDeclaration(node) && node.name?.text === name)
    .map(node => node.type.getText(ast)).sort();
  assert.deepEqual(returns('fileFrom'), ['File']);
  assert.deepEqual(returns('globSync'), ['Dirent[]', 'string[]', '(string | Dirent)[]'].sort());
  assert.deepEqual(returns('glob'), ['AsyncGenerator<Dirent>', 'AsyncGenerator<string>', 'AsyncGenerator<string | Dirent>'].sort());
  assert.doesNotMatch(fs, /from "\.\.\/|lith:internal:/);
});

test('crypto declarations expose SecretKey with private constructor and strip __PlatformObject base', async () => {
  const declarations = await generateModulesDts();
  const crypto = declarations.match(/declare module "lith:crypto" \{([\s\S]*?)\n\}/)?.[1];
  assert.ok(crypto);
  assert.match(crypto, /export class SecretKey implements Disposable \{/);
  assert.match(crypto, /private constructor\(\);/);
  assert.doesNotMatch(crypto, /__PlatformObject|from "\.\.\/|lith:internal:/);
});

test('std runtime regressions: worker Listeners, ListFormat IteratorClose, CompressionStream cancel, SetRecord validation', async () => {
  // 1) lith/worker.ts: LIFO off() and once() re-entrant fired guard
  let portCb = null;
  const reported = [];
  const workerMod = loadStdTs('lith/worker.ts', {
    'lith:internal:core': { const: { STATUS_OK: 0, STATUS_EXCEPTION: 1, STATUS_CLOSED: 2, STATUS_OUT_OF_MEMORY: 3, PORT_KEEP_ALIVE: 1, MESSAGE_PORT: 1, MESSAGE_ERROR_PORT: 2 } },
    'lith:internal:runtime': {
      isolateReferenceRelease() {},
      isolateRequestExit() {},
      portBind() {},
      portClose() {},
      portOpen(cb) { portCb = cb; return {}; },
      portRef() {},
      workerData: () => null,
      workerPost() {},
      workerPostParent() {},
      workerStart: () => ({}),
      workerThreadId: () => 0,
    },
    'values/clone.js': { __detach: (v) => v, __uncaughtOf: (v) => v },
    'async/promise.js': { __reportError: (error) => { reported.push(error); } },
    'async/timers.js': { setTimeout },
    'text/console.js': { inspectValue: String },
    'values/errors.js': { Error },
  });
  const w = new workerMod.Worker(0);
  const log = [];
  const fn = (v) => log.push(v);
  w.on('message', fn);
  w.once('message', fn);
  w.off('message', fn); // LIFO removes the .once registration, keeping persistent .on
  portCb(0, 'a');
  portCb(0, 'b');
  assert.deepEqual(log, ['a', 'b']);

  const onceLog = [];
  w.off('message', fn);
  w.on('message', (v) => { if (v === 'outer') portCb(0, 'inner'); });
  w.once('message', (v) => onceLog.push(v));
  portCb(0, 'outer');
  assert.deepEqual(onceLog, ['inner']);

  // What nothing caught in the Worker: the value for a listener, and an uncaught error of this program without one
  const thrown = new TypeError('thrown'), heard = [], hear = (error) => { heard.push(error); };
  portCb(1, thrown);
  portCb(1, 7);
  assert.equal(reported[0], thrown);
  assert.equal(reported[1].message, 'Unhandled error. (7)');
  w.on('error', hear);
  portCb(1, thrown);
  assert.deepEqual([heard.length, heard[0] === thrown, reported.length], [1, true, 2]);

  // 2) intl/text.ts: ListFormat closes iterator before throwing TypeError on non-string item
  let closed = 0;
  const intlMod = loadStdTs('intl/text.ts', {
    'intl/options.js': {
      isCurrencyCode: () => true,
      sanctionedUnits: () => [],
      isUnicodeType: () => true,
      unicodeKeyword: () => '',
      dropUnicodeKeyword: (s) => s,
      withUnicodeKeyword: (s) => s,
      __intl_language: () => 'en',
      __intl_optionsObject: () => false,
      __intl_parts: () => [],
      __intl_requestedLocales: () => [],
      __intl_resolveLocale: () => 'en',
      __intl_stringOption: (_v, _a, _n, _c, d) => d,
      __intl_supportedLocalesOf: () => ['en'],
    },
    'lith:internal:core': { is: { undefined: (x) => x === undefined, string: (x) => typeof x === 'string' } },
    'lith:internal:system': {
      intlListNew: () => ({}),
      intlListLocale: () => 'en',
      intlListParts: () => [],
    },
    'binary/buffer.js': { Uint8Array, Uint32Array },
    'numbers/numconv.js': { __toIntegerOrInfinity: (x) => Math.trunc(Number(x)) },
    'values/errors.js': { RangeError, TypeError },
    'values/core.js': { __rt_toString: (x) => String(x), __rt_truthy: Boolean },
    'collections/iter.js': {
      __rt_iterOpen: (obj) => obj[Symbol.iterator](),
      __iterCloseQuiet: (it) => { try { it.return?.(); } catch {} },
    },
    'values/object.js': { __newObject: () => ({}), __objSet: (o, k, v) => { o[k] = v; } },
  });
  const lf = new intlMod.ListFormat('en');
  assert.throws(() => lf.format({
    [Symbol.iterator]() {
      return {
        next() { return { value: { toString() { assert.equal(closed, 1); throw new Error('boom'); } }, done: false }; },
        return() { closed++; return { value: undefined, done: true }; },
      };
    },
  }), TypeError);
  assert.equal(closed, 1);

  // 3) streams/compress.ts: downstream cancel during backpressure resolves cleanly without enqueue TypeError
  let canEnqueue = true;
  let resumeBackpressure = null;
  let enqueued = 0;
  let transformFn = null;
  const compressMod = loadStdTs('streams/compress.ts', {
    'lith:internal:system': {
      compressionGunzip: () => ({}),
      compressionStep: (_s, _in, out) => { out[0] = 1; return { consumed: 0, produced: 4, state: 1 }; },
    },
    'binary/buffer.js': { Uint8Array, __cryptoView: (c) => c instanceof Uint8Array ? c : null },
    'streams/transform.js': {
      TransformStream: class {
        constructor(t) { transformFn = t.transform; this.readable = {}; this.writable = {}; }
      },
    },
    'streams/readable.js': { __rsControllerCanCloseOrEnqueue: () => canEnqueue },
    'async/promise.js': { Promise },
    'streams/stream-util.js': { __sResolved: (v) => Promise.resolve(v), __sThen: (p, onF) => p.then(onF) },
    'values/errors.js': { RangeError, TypeError },
    'binary/compress-limit.js': { __maxOutputLength: () => 1e9 },
  });
  compressMod.__lib_new_DecompressionStream('gzip');
  const bpPromise = new Promise((r) => { resumeBackpressure = r; });
  const fakeController = {
    __cleared: false,
    __stream: { __backpressure: true, __backpressureChangePromise: bpPromise, __readable: { __controller: {} } },
    enqueue() {
      if (!canEnqueue) throw new TypeError('The readable side of the TransformStream cannot accept chunks');
      enqueued++;
    },
  };
  const pending = transformFn(new Uint8Array([1, 2]), fakeController);
  assert.equal(enqueued, 1);
  // Simulate reader.cancel(reason) while parked on backpressure
  canEnqueue = false;
  fakeController.__cleared = true;
  resumeBackpressure();
  assert.equal(await pending, undefined);
  assert.equal(enqueued, 1);

  // 4) collections/collections.ts: ES2025 Set methods validate GetSetRecord(other) upfront even when this.size === 0 or shadowed Set
  const shadowed = new WeakSet();
  const collectionsMod = loadStdTs('collections/collections.ts', {
    'lith:internal:core': {
      const: { TABLE_KIND_DEFAULT: 0, TABLE_KIND_SET: 1 },
      arr: { alloc: (n) => new Array(n), len: (a) => a.length, get: (a, i) => a[i], push: (a, v) => a.push(v) },
      is: {
        undefined: (x) => x === undefined, null: (x) => x === null, number: (x) => typeof x === 'number',
        string: (x) => typeof x === 'string', boolean: (x) => typeof x === 'boolean', bigint: (x) => typeof x === 'bigint',
        function: (x) => typeof x === 'function', array: Array.isArray,
      },
      str: { concat: (a, b) => String(a) + String(b) },
    },
    'lith:internal:runtime': {
      tableNew: () => new Map(),
      tableGet: (t, k) => t.get(k),
      tableGetOrInsert: (t, k, v) => { if (!t.has(k)) t.set(k, v); return t.get(k); },
      tableHas: (t, k) => t.has(k),
      tableSet: (t, k, v) => t.set(k, v),
      tableDelete: (t, k) => t.delete(k),
      tableClear: (t) => t.clear(),
      tableSize: (t) => t.size,
      tableCursor: () => ({ idx: -1, keys: null }),
      tableStep: (t, c) => { c.keys ??= [...t.entries()]; c.idx++; return c.idx < c.keys.length; },
      tableNextKey: (_t, c) => c.keys[c.idx][0],
      tableNextValue: (_t, c) => c.keys[c.idx][1],
      valueCanonicalKey: (k) => Object.is(k, -0) ? 0 : k,
    },
    'values/equality.js': { __sameValueZero: Object.is },
    'values/core.js': {
      __isPrimitive: (x) => x === null || (typeof x !== 'object' && typeof x !== 'function'),
      __rt_truthy: Boolean,
      __toNumber: (x) => Number(x),
      __arrayGet: (a, i) => a[i],
      __rt_toString: (x) => String(x),
    },
    'values/util.js': { __describeTyped: (x) => String(x) },
    'values/object.js': { __objSet: (o, k, v) => { o[k] = v; }, __rt_getElement: (o, i) => o[i], __rt_shadowed: (o) => shadowed.has(o) },
    'values/errors.js': { RangeError, TypeError },
    'numbers/numconv.js': { __toIntegerOrInfinity: (n) => !Number.isFinite(n) ? n : Math.trunc(n) },
    'collections/iter.js': {
      __iterClose: (it) => it.return?.(),
      __iterCloseQuiet: (it) => { try { it.return?.(); } catch {} },
      __iterFromObject: (it) => ({ next: () => it.next(), return: () => it.return?.(), value: undefined }),
      __rt_iterOpen: (x) => x[Symbol.iterator](),
      __iterStep: (it) => { const r = it.next(); if (r.done) return false; it.value = r.value; return true; },
      __rt_iterToArray: (it) => [...it],
      __mapIter: () => ({ next: () => ({ done: true, value: undefined }) }),
      __setIter: (s) => { const keys = [...s.table.keys()]; let i = 0; return { next: () => i < keys.length ? { done: false, value: keys[i++] } : { done: true, value: undefined } }; },
    },
  });
  const emptySet = new collectionsMod.Set();
  const methods = ['union', 'intersection', 'difference', 'symmetricDifference', 'isSubsetOf', 'isSupersetOf', 'isDisjointFrom'];
  for (const m of methods) {
    assert.throws(() => emptySet[m]({ size: NaN, has: () => false, keys: () => ({}) }), TypeError, m);
    assert.throws(() => emptySet[m]({ size: -1, has: () => false, keys: () => ({}) }), RangeError, m);
    assert.throws(() => emptySet[m]({ size: 0, has: 42, keys: () => ({}) }), TypeError, m);
    assert.throws(() => emptySet[m]({ size: 0, has: () => false, keys: null }), TypeError, m);
    const badSet = new collectionsMod.Set();
    badSet.has = null;
    shadowed.add(badSet);
    assert.throws(() => emptySet[m](badSet), TypeError, `${m} shadowed Set`);
  }
});
