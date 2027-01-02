// @lapisui/nfc session lifecycle, overlap, Activity destruction, and write cancellation on Android (no device needed).
import { test } from "node:test";
import assert from "node:assert/strict";

import { androidHost } from "../../bindgen-android/test-support/host.mjs";

const makeHost = (tag, procKey = tag) => androidHost(new URL(`../src/host/android.ts?${tag}`, import.meta.url), `
  const procMap = globalThis.__nfcTestProcs ?? (globalThis.__nfcTestProcs = new Map());
  const proc = procMap.get(${JSON.stringify(procKey)}) ?? (() => {
    const makeAct = id => ({ id, isSame(o) { return o?.id === id; }, isFinishing: () => false, isDestroyed: () => false, close() {}, [Symbol.dispose]() {} });
    const p = {
      nextToken: 1,
      locks: new Map(),
      slots: new Map(),
      dead: new Set(),
      state: {
        act: makeAct(1),
        makeAct,
        reader: null,
        lifecycle: null,
        blank: false,
        onStep: null,
        disableCount: 0,
      },
    };
    procMap.set(${JSON.stringify(procKey)}, p);
    return p;
  })();
  const isAlive = h => h != null && !proc.dead.has(h);
  const dispose = (extra = {}) => ({ ...extra, close() {}, [Symbol.dispose]() {} });
  export const state = proc.state;
  export const killHolder = h => { proc.dead.add(h); };
  export const application = () => ({ as: () => ({}) });
  export const activity = () => state.act;
  export class Activity {
    constructor(raw) { this._raw = raw; }
    get id() { return this._raw.id; }
    isSame(o) { return o?.id === this._raw.id; }
    isFinishing() { return this._raw.isFinishing(); }
    isDestroyed() { return this._raw.isDestroyed(); }
    close() {}
    [Symbol.dispose]() {}
  }
  export class Application {
    constructor() {}
    registerActivityLifecycleCallbacks(cb) { state.lifecycle = cb; }
    close() {}
    [Symbol.dispose]() {}
  }
  export const Application_ActivityLifecycleCallbacks = { implement(m) { return dispose(m); } };
  export const NfcAdapter_ReaderCallback = {
    implement(m) {
      return { ...m, ref() { return this; }, unref() { return this; }, close() { proc.dead.add(this); }, [Symbol.dispose]() { this.close(); } };
    },
  };
  export const LapisHost = {
    async acquireLock(name, holder, timeoutMs) {
      if (!isAlive(holder)) return 0;
      const deadline = Date.now() + timeoutMs;
      while (true) {
        if (!isAlive(holder)) return 0;
        const cur = proc.locks.get(name);
        if (!cur || !isAlive(cur.holder)) {
          const token = proc.nextToken++;
          proc.locks.set(name, { token, holder });
          return token;
        }
        if (Date.now() >= deadline) return 0;
        await new Promise(r => setImmediate(r));
      }
    },
    releaseLock(name, token) {
      if (proc.locks.get(name)?.token === token) proc.locks.delete(name);
    },
    claimSlot(name, holder) {
      if (!isAlive(holder)) return 0;
      const cur = proc.slots.get(name);
      if (cur && cur.busy && isAlive(cur.holder)) return 0;
      const token = proc.nextToken++;
      proc.slots.set(name, { token, holder, busy: true });
      return token;
    },
    yieldSlot(name, token) {
      const cur = proc.slots.get(name);
      if (cur && cur.token === token) cur.busy = false;
    },
    releaseSlot(name, token) {
      const cur = proc.slots.get(name);
      if (!cur || cur.token !== token) return false;
      proc.slots.delete(name);
      return true;
    },
  };
  export const NfcAdapter = {
    FLAG_READER_NFC_A: 1, FLAG_READER_NFC_B: 2, FLAG_READER_NFC_F: 4, FLAG_READER_NFC_V: 8, FLAG_READER_SKIP_NDEF_CHECK: 128,
    getDefaultAdapter: () => dispose({
      isEnabled: () => true,
      async enableReaderMode(_act, cb) { state.reader = cb; },
      async disableReaderMode() { state.disableCount++; state.reader = null; },
    }),
  };
  export const NdefMessage = { create: bytes => dispose({ bytes }) };
  export const Ndef = {
    get: () => state.blank ? null : dispose({
      isConnected: () => false,
      async connect() { await state.onStep?.("connect"); },
      async writeNdefMessage() { await state.onStep?.("write"); },
      async close_() { await state.onStep?.("close"); },
    }),
  };
  export const NdefFormatable = {
    get: () => dispose({
      async connect() { await state.onStep?.("connect"); },
      async format() { await state.onStep?.("format"); },
      async close_() { await state.onStep?.("close"); },
    }),
  };
  export const IsoDep = { get: () => null };
  export const makeTag = () => dispose({ getId: () => new Uint8Array([0xab, 0xcd]) });
`);

test("a write is called off during connect, runs to completion once writing starts, and formats blank tags", async () => {
  const { host, fixture } = await makeHost("cancel-write");
  const { state, makeTag } = fixture;

  // 1) Aborting during connect cancels with USER_CANCELLED and never calls writeNdefMessage
  {
    const steps = [];
    const ac = new AbortController();
    const closed = Promise.withResolvers();
    state.onStep = async (step) => {
      steps.push(step);
      if (step === "connect") ac.abort();
      if (step === "close") closed.resolve();
    };
    const p = host.write([{ recordType: "empty", data: new Uint8Array(0) }], { signal: ac.signal });
    await new Promise(r => setImmediate(r));
    state.reader.onTagDiscovered(makeTag());
    await assert.rejects(p, { code: "USER_CANCELLED" });
    await closed.promise;
    assert.deepEqual(steps, ["connect", "close"]);
  }

  // 2) Aborting once writeNdefMessage has begun does not cancel; write finishes normally
  {
    const steps = [];
    const ac = new AbortController();
    state.onStep = async (step) => {
      steps.push(step);
      if (step === "write") ac.abort();
    };
    const p = host.write([{ recordType: "empty", data: new Uint8Array(0) }], { signal: ac.signal });
    await new Promise(r => setImmediate(r));
    state.reader.onTagDiscovered(makeTag());
    await p;
    assert.deepEqual(steps, ["connect", "write", "close"]);
  }

  // 3) Blank tag uses NdefFormatable.format
  {
    state.blank = true;
    const steps = [];
    state.onStep = async (step) => { steps.push(step); };
    const p = host.write([{ recordType: "empty", data: new Uint8Array(0) }]);
    await new Promise(r => setImmediate(r));
    state.reader.onTagDiscovered(makeTag());
    await p;
    assert.deepEqual(steps, ["connect", "format", "close"]);
    state.blank = false;
  }
});

test("overlap is refused, a delivered tag does not steal a later reader, and Activity destruction cancels only its own pending tap", async () => {
  const { host, fixture } = await makeHost("lifecycle");
  const { state, makeTag } = fixture;

  // Pending tap blocks overlapping open and write
  const firstP = host.open({ technology: "ndef" });
  await new Promise(r => setImmediate(r));
  await assert.rejects(host.open({ technology: "ndef" }), { code: "UNSUPPORTED_OPTION" });
  await assert.rejects(host.write([{ recordType: "empty", data: new Uint8Array(0) }]), { code: "UNSUPPORTED_OPTION" });

  // Once first tag is delivered, a second open is allowed, and closing first does not disable second's reader
  state.reader.onTagDiscovered(makeTag());
  const firstTag = await firstP;
  assert.equal(firstTag.serialNumber, "abcd");

  const secondP = host.open({ technology: "ndef" });
  await new Promise(r => setImmediate(r));
  await firstTag.close();
  assert.notEqual(state.reader, null, "closing first tag must not disable second reader");
  state.reader.onTagDiscovered(makeTag());
  const secondTag = await secondP;
  await secondTag.close();
  assert.equal(state.reader, null, "closing last owner disables reader mode");

  // Activity destruction cancels pending open and pending write, and ignores stale Activity destruction
  const lostRead = host.open({ technology: "ndef" });
  await new Promise(r => setImmediate(r));
  const oldAct = state.act;
  const staleReader = state.reader;
  state.act = state.makeAct(2);
  state.lifecycle.onActivityDestroyed(oldAct);
  await assert.rejects(lostRead, { code: "USER_CANCELLED" });

  const lostWrite = host.write([{ recordType: "empty", data: new Uint8Array(0) }]);
  await new Promise(r => setImmediate(r));
  // Destroying the old Activity must NOT cancel the new Activity's write
  state.lifecycle.onActivityDestroyed(oldAct);
  staleReader.onTagDiscovered(makeTag());
  assert.notEqual(state.reader, null, "replacement reader stays active");
  state.lifecycle.onActivityDestroyed(state.act);
  await assert.rejects(lostWrite, { code: "USER_CANCELLED" });
  await new Promise(r => setImmediate(r));
  assert.equal(state.reader, null, "reader released after Activity destruction");
});

test("process-wide NFC reservation blocks a second isolate while pending, preserves handoff on close, and recovers when a Worker dies", async () => {
  const { host: isoA, fixture: fixA } = await makeHost("multi-a", "multi-isolate");
  const { host: isoB } = await makeHost("multi-b", "multi-isolate");
  const { state, makeTag, killHolder } = fixA;

  // 1) While isolate A waits for a tap, isolate B is refused with UNSUPPORTED_OPTION and cannot steal the reader.
  const pA = isoA.open({ technology: "ndef" });
  await new Promise(r => setImmediate(r));
  const readerA = state.reader;
  assert.notEqual(readerA, null);
  await assert.rejects(isoB.open({ technology: "ndef", signal: AbortSignal.timeout(100) }), { code: "UNSUPPORTED_OPTION" });
  await assert.rejects(isoB.write([{ recordType: "empty", data: new Uint8Array(0) }], { signal: AbortSignal.timeout(100) }), { code: "UNSUPPORTED_OPTION" });
  assert.equal(state.reader, readerA, "refused isolate B must not displace isolate A's reader");

  // 2) Once isolate A receives its tag, isolate B can open a reader, and closing A's tag must not disable B's reader.
  readerA.onTagDiscovered(makeTag());
  const tagA = await pA;
  const pB = isoB.open({ technology: "ndef" });
  await new Promise(r => setImmediate(r));
  const readerB = state.reader;
  assert.notEqual(readerB, null);
  assert.notEqual(readerB, readerA);

  const disablesBefore = state.disableCount;
  await tagA.close();
  assert.equal(state.disableCount, disablesBefore, "closing superseded tag from isolate A must not disable isolate B's reader");
  assert.equal(state.reader, readerB);

  readerB.onTagDiscovered(makeTag());
  const tagB = await pB;
  await tagB.close();
  assert.equal(state.disableCount, disablesBefore + 1, "closing current owner disables reader mode");
  assert.equal(state.reader, null);

  // 3) If isolate A terminates while holding a pending reader, isolate B is not permanently blocked.
  void isoA.open({ technology: "ndef" }).catch(() => {});
  await new Promise(r => setImmediate(r));
  const deadReader = state.reader;
  assert.notEqual(deadReader, null);
  killHolder(deadReader);

  const pB2 = isoB.open({ technology: "ndef" });
  await new Promise(r => setImmediate(r));
  assert.notEqual(state.reader, null);
  assert.notEqual(state.reader, deadReader, "isolate B reclaims NFC reader after dead Worker");
  state.reader.onTagDiscovered(makeTag());
  const tagB2 = await pB2;
  await tagB2.close();
  assert.equal(state.reader, null);
});
