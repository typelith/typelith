import assert from "node:assert/strict";
import { test } from "node:test";
import { alignUp8, viewUint8, viewInt32, viewDataView } from "../src/hir/ids.ts";
import { SectionDirectory, verifyOffsets } from "../src/hir/wire/section-wire.ts";
import { WorkSeg } from "../src/hir/tree/segment.ts";
import { compactWorkSeg, decodeTreeSeg } from "../src/hir/wire/wire.ts";
import { encodeFrontendEntry, decodeFrontendEntry } from "../src/driver/cache/frontend-store.ts";
import { HEADER, payloadChecksum } from "../src/driver/cache/store.ts";
import { SelectorDemands } from "../src/hir/types/receiver-demand.ts";
import { BatchReceiver, BatchSender } from "../src/driver/project/batch.ts";

test("SegWire unsigned alignment, span bounds, stride and offset endpoints", () => {
  assert.equal(alignUp8(0x7ffffff9), 0x80000000);
  assert.equal(alignUp8(0xfffffff8), 0xfffffff8);
  for (const n of [-1, NaN, Infinity, 1.5, 0xfffffff9]) assert.throws(() => alignUp8(n));
  const span = { buffer: new ArrayBuffer(512), byteOffset: 8, byteLength: 56 };
  const dv = viewDataView(span);
  [1, 2, 48, 8].forEach((n, i) => dv.setUint32(32 + i * 4, n, true));
  assert.equal(new SectionDirectory(dv, "test", 1).read(0).itemCount, 2);
  dv.setUint32(36, 0x40000002, true);
  assert.throws(() => new SectionDirectory(dv, "test", 1).read(0), /extent/);
  assert.throws(() => viewInt32(span, 52, 2));
  assert.throws(() => viewUint8({ ...span, byteOffset: 1 }));
  verifyOffsets(Uint32Array.of(0, 0, 2), 2);
  for (const a of [[1, 2], [0, 3, 2], [0, 1]]) assert.throws(() => verifyOffsets(Uint32Array.from(a), 2));
});

test("a cached segment is read in place, and its bytes do not depend on where they lay", () => {
  const tree = compactWorkSeg(WorkSeg.createEmpty("app:main.ts", "tir"), "tir", true).backing();
  const entry = encodeFrontendEntry(["x"], tree);
  const raw = new Uint8Array(new SharedArrayBuffer(HEADER + entry.length));
  raw.set(entry, HEADER);
  const hit = decodeFrontendEntry(raw.subarray(HEADER)).seg;
  assert.equal(hit.buffer, raw.buffer);
  assert.deepEqual(viewUint8(hit), viewUint8(tree));
  assert.equal(decodeTreeSeg(hit).backing().buffer, raw.buffer);
  assert.deepEqual(payloadChecksum(encodeFrontendEntry(["x"], hit)), payloadChecksum(entry));
});

test("receiver evidence joins per key and access, reflection absorbs closed sites", () => {
  const demands = new SelectorDemands();
  for (const key of ["A", "B", "A"]) demands.add("name", "Get", { kind: "Closed", keys: [key] });
  demands.add("name", "HasOwn");
  assert.deepEqual(demands.get("name", "Get").keys, ["A", "B"]);
  demands.add("name", "Get");
  assert.equal(demands.get("name", "Get").kind, "Open");
  assert.equal(demands.get("name", "Set"), undefined);
});

test("BatchInit is sent once per physical worker and deltas reject a stale context", () => {
  const send = new BatchSender(), receive = new BatchReceiver();
  const task = { kind: "module", build: { id: "1" }, moduleKey: "a" };
  assert.deepEqual(receive.unpack(send.pack(task)), task);
  const delta = send.pack({ ...task, moduleKey: "b" });
  assert.equal(delta.init, undefined);
  assert.throws(() => new BatchReceiver().unpack(delta), /missing/);
  assert.deepEqual(receive.unpack(delta), { ...task, moduleKey: "b" });
  assert.ok(new BatchSender().pack(task).init);
});

test("Worker batch keeps DWARF source bytes paired with each module", () => {
  const send = new BatchSender(), receive = new BatchReceiver();
  const build = { id: "debug" };
  for (const [moduleKey, text] of [["a", "😀"], ["b", "abcd"], ["c", undefined]]) {
    const sourceBytes = text === undefined ? undefined : new TextEncoder().encode(text);
    const task = { kind: "module", build, moduleKey, sourceBytes };
    const packet = structuredClone(send.pack(task));
    assert.deepEqual(receive.unpack(packet).sourceBytes, sourceBytes, moduleKey);
    if (packet.init) assert.equal(Object.hasOwn(packet.init, "sourceBytes"), false);
  }
});
