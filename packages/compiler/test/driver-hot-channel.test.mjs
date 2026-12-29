import { test } from "node:test";
import assert from "node:assert/strict";
import { HotConnection } from "../src/driver/watch/watch.ts";
import { readHello, receipt, transfer } from "../src/driver/hot-reload/hot-channel.ts";
import { decodeCbor, encodeCbor } from "../src/driver/hot-reload/dev-cbor.ts";

const base = 0x1000000000000000n;
const page = 4096;
function session(hotEpoch = 0, next = base) {
  const input = [
    { type: "dev.hello", version: 1, role: "hot", hotEpoch },
    { type: "dev.hotArena", hotVersion: 1, version: 1, page, base, size: 64 * 1024 * 1024, next,
      symbols: [[Uint8Array.of(97), base + 1n]] },
  ];
  const output = [];
  return {
    input, output,
    async read() {
      const frame = input.shift();
      if (!frame) throw new Error("disconnected");
      return decodeCbor(encodeCbor(frame));
    },
    async write(frame) { output.push(decodeCbor(encodeCbor(frame))); },
    setReconnect(accept) { this.resume = async replacement => (await accept(replacement))(); },
  };
}

test("hot/1 checks role, versions, cursor and 64-bit symbol addresses", async () => {
  const initial = session();
  assert.deepEqual((await readHello(initial)).symbols, [["a", base + 1n]]);
  for (const [index, field, value] of [[0, "role", "isolate"], [0, "version", 2], [1, "next", base + 1n],
    [1, "hotVersion", 2], [1, "page", 0], [1, "symbols", [["a", 7]]]]) {
    const peer = session();
    peer.input[index][field] = value;
    await assert.rejects(readHello(peer), /invalid executor/);
  }
});

test("hot/1 sorts segments and independently chunks each into authenticated bstr frames", async () => {
  const peer = session();
  const first = new Uint8Array(262145).fill(17);
  await transfer(peer, 11, 5n, 1n, base, [
    { address: base + 266240n, size: 4096n, protection: 1, content: Uint8Array.of(2, 3) },
    { address: base, size: 266240n, protection: 5, content: first },
  ]);
  const [begin, ...stream] = peer.output;
  assert.deepEqual(begin.segments, [[base, 266240, 5, 262145], [base + 266240n, 4096, 1, 2]]);
  assert.equal(begin.hotEpoch, 5);
  for (const frame of stream) {
    assert.equal(frame.owner, null);
    assert.equal(frame.kind, "codeArena");
    assert.equal(frame.id, 11);
  }
  assert.deepEqual(stream.map(f => [f.event, f.offset, f.data?.byteLength, f.bytes]), [
    ["chunk", 0, 262144, undefined], ["chunk", 262144, 1, undefined],
    ["chunk", 262145, 2, undefined], ["finished", undefined, undefined, 262147],
  ]);
  assert.deepEqual(stream[2].data, Uint8Array.of(2, 3));
});

test("hot/1 accepts rejection only with unchanged epoch and consumed pages", () => {
  const next = base + 4096n;
  const packet = { type: "dev.hotReceipt", version: 1, hotVersion: 1, id: 9, status: 4, hotEpoch: 17, next };
  assert.equal(receipt(packet, 9, 17n, next), 4);
  for (const bad of [{ id: 8 }, { status: 5 }, { next: base }, { status: 0 }, { hotEpoch: 18 }]) {
    assert.throws(() => receipt({ ...packet, ...bad }, 9, 17n, next), /receipt/);
  }
});

test("hot/1 reconnect recovers a lost receipt without replay, retries only untouched batches", async () => {
  const first = session();
  const connection = await HotConnection.open(first, "", () => ({ defineAbsolute() {}, dispose() {} }));
  for (const rows of [[[Uint8Array.of(97), base + 2n]], [], [[Uint8Array.of(98), base + 1n]]]) {
    const changed = session();
    changed.input[1].symbols = rows;
    await assert.rejects(first.resume(changed), /does not match/);
    assert.deepEqual(changed.output.map(f => f.type), ["dev.ready"]);
  }
  connection.dispose();
  for (const state of ["committed", "untouched", "consumed"]) {
    const peer = session();
    const next = base + 4096n;
    const successor = session(state === "committed" ? 1 : 0, state === "untouched" ? base : next);
    successor.input.push({ type: "dev.hotReceipt", version: 1, hotVersion: 1, id: 1, status: 0, hotEpoch: 1, next });
    const jit = {
      defineAbsolute() {}, beginBatch() {}, addObject() {}, dispose() {}, lookup() { return base; },
      seal() { return [{ address: base, size: 4096n, protection: 5, content: Uint8Array.of(1) }]; },
    };
    const conn = await HotConnection.open(peer, "", () => jit);
    const commit = conn.commit(new Uint8Array(), "apply");
    await peer.resume(successor);
    if (state === "consumed") await assert.rejects(commit, /incomplete or rejected/);
    else assert.deepEqual(await commit, { applied: true });
    assert.equal(successor.output.filter(f => f.type === "dev.hotBegin").length, state === "untouched" ? 1 : 0);
    conn.dispose();
  }
});
