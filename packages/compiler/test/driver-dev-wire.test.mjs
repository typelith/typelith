import assert from "node:assert/strict";
import { test } from "node:test";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { encodeCbor, decodeCbor } from "../src/driver/hot-reload/dev-cbor.ts";
import { DevWire, devKey } from "../src/driver/hot-reload/dev-wire.ts";
import { encodePacket } from "../src/host/cdp.ts";
import { challenge, frame, hotHello } from "./dev-client.mjs";

test("TC-A0 canonical CBOR vectors, wide integers and binary views", () => {
  for (const [hex, value] of [
    ["00", 0], ["1818", 24], ["1903e8", 1000], ["1a000f4240", 1000000],
    ["1b0000000100000000", 4294967296], ["1bffffffffffffffff", 0xffffffffffffffffn],
    ["3903e7", -1000], ["3bffffffffffffffff", -0x10000000000000000n],
    ["f98000", -0], ["f90001", 2 ** -24], ["f93e00", 1.5], ["fa47c35010", 100000.125],
    ["fb3ff199999999999a", 1.1], ["62c3bc", "ü"], ["63efbbbf", "\ufeff"],
    ["83f4f5f6", [false, true, null]], ["a2617a80626161a0", { aa: {}, z: [] }],
    ["a26162f662c3bc01", { ü: 1, b: null }], ["4401020304", Uint8Array.of(1, 2, 3, 4)],
  ]) {
    assert.equal(encodeCbor(value).toHex(), hex);
    assert.deepEqual(decodeCbor(Uint8Array.fromHex(hex)), value);
  }
  const map = { ["__proto__"]: { x: 42 } };
  assert.deepEqual(decodeCbor(encodeCbor(map)), map);
  const blob = Uint8Array.fromHex("4401020304");
  assert.equal(decodeCbor(blob).buffer, blob.buffer);
  assert.equal(encodeCbor(new Uint8Array(262144)).length, 262149);
});

test("TC-A0 rejects noncanonical, malformed and over-limit CBOR", () => {
  for (const hex of ["", "ff", "9f", "1801", "7800", "fa3f800000", "61ff", "f97c00", "c1",
    "1b", "4201", "8200", "5bffffffffffffffff", "0001", "a2617a80616100", "a2617a80617a00",
    "a10100", "81".repeat(65) + "00"]) {
    assert.throws(() => decodeCbor(Uint8Array.fromHex(hex)), hex === "61ff" ? TypeError : /Invalid deterministic dev CBOR/, hex);
  }
  for (const bad of [Infinity, NaN, "\ud800", 1n << 64n, -(1n << 64n) - 1n, new Uint8Array(1 << 24)]) {
    assert.throws(() => encodeCbor(bad));
  }
});

const crypto = {
  randomBytes, timingSafeEqual,
  hmac: (key, bytes) => createHmac("sha256", key).update(bytes).digest(),
};

function peer() {
  const hex = devKey(crypto);
  assert.match(hex, /^[a-f0-9]{64}$/);
  const client = challenge(Buffer.from(hex, "hex"));
  const writes = [], reads = [];
  const wire = new DevWire(hex, crypto, b => writes.push(Buffer.from(b)), packet => reads.push(packet), () => reads.push("closed"));
  function handshake() {
    for (const byte of client.first) wire.receive(Uint8Array.of(byte));
    assert.equal(wire.authenticated, false);
    return client.verify(writes.shift());
  }
  return { wire, first: client.first, reads, writes, handshake };
}

test("TC-A0 proofs, directional MAC keys, arbitrary TCP splits and signed close", () => {
  const { wire, reads, writes, handshake } = peer();
  const { final, c2s, s2c } = handshake();
  const run = { version: 1, type: "dev.run" };
  const data = frame(c2s, 0, encodeCbor(hotHello));
  wire.receive(Buffer.concat([final, data.subarray(0, 3)]));
  assert.equal(wire.authenticated, true);
  assert.deepEqual(reads, []);
  wire.receive(data.subarray(3));
  assert.deepEqual(reads, [hotHello]);
  wire.send(run);
  assert.deepEqual(writes.shift(), frame(s2c, 0, encodeCbor(run)));
  wire.close();
  assert.deepEqual(writes.shift(), frame(s2c, 1, encodeCbor({ version: 1, type: "dev.close" })));
  assert.deepEqual(writes.shift(), frame(s2c, 2, Buffer.alloc(0)));
  wire.close();
  assert.deepEqual(writes, []);
  assert.throws(() => wire.send(run));

  const p = peer();
  const h = p.handshake();
  p.wire.receive(Buffer.concat([h.final, frame(h.c2s, 0, encodeCbor(hotHello)), frame(h.c2s, 1, Buffer.alloc(0))]));
  assert.deepEqual(p.reads, [hotHello, "closed"]);
});

test("TC-A0 bad proofs, tampering, replay, wrong direction and oversized headers are terminal", () => {
  const p = peer();
  p.first[42] ^= 1;
  assert.throws(() => p.wire.receive(p.first));
  assert.deepEqual(p.writes, []);
  for (const mode of ["proof", "body", "replay", "direction", "oversize"]) {
    const { wire, handshake, reads } = peer();
    const { final, c2s, s2c } = handshake();
    const record = frame(mode === "direction" ? s2c : c2s, 0, encodeCbor({ version: 1 }));
    if (mode === "body") record[4] ^= 1;
    if (mode === "proof") final[0] ^= 1;
    if (mode === "oversize") record.writeUInt32BE((1 << 24) + 1, 0);
    if (mode === "replay") wire.receive(Buffer.concat([final, record]));
    assert.throws(() => wire.receive(mode === "replay" ? record : Buffer.concat([final, record])));
    assert.equal(reads.length, mode === "replay" ? 1 : 0);
    assert.throws(() => wire.send({}));
  }
});

test("a packet that cannot be encoded is refused and the channel goes on", () => {
  const { wire, handshake, writes } = peer();
  const { final } = handshake();
  wire.receive(final);
  writes.length = 0;
  assert.throws(() => wire.send({ version: 1, type: "dev.command", params: { text: "\ud800" } }), /Invalid deterministic dev CBOR/);
  wire.send({ version: 1, type: "dev.run" });
  assert.equal(writes.length, 1);
});

test("CDP JSON exit converts nested CBOR bytes to Base64 and rejects nested bigints", () => {
  const safe = decodeCbor(encodeCbor({
    max: Number.MAX_SAFE_INTEGER,
    min: Number.MIN_SAFE_INTEGER,
    hi32: 4294967296,
    lo32: -4294967297,
  }));
  assert.deepEqual(JSON.parse(encodePacket(safe)), {
    max: Number.MAX_SAFE_INTEGER,
    min: Number.MIN_SAFE_INTEGER,
    hi32: 4294967296,
    lo32: -4294967297,
  });

  const shared = Uint8Array.of(1, 2, 3);
  const nested = decodeCbor(encodeCbor({
    data: shared,
    nested: { bytes: Uint8Array.of(4, 5), list: [Uint8Array.of(6), { raw: Uint8Array.of(7, 8, 9) }] },
    ["__proto__"]: { bin: Uint8Array.of(10) },
  }));
  const encoded = encodePacket(nested);
  assert.deepEqual(JSON.parse(encoded), {
    data: "AQID",
    nested: { bytes: "BAU=", list: ["Bg==", { raw: "BwgJ" }] },
    ["__proto__"]: { bin: "Cg==" },
  });
  // Does not mutate decoded Uint8Array fields in place, and converts Node Buffer views too.
  assert.ok(nested.data instanceof Uint8Array);
  assert.deepEqual(JSON.parse(encodePacket({ buf: Buffer.from([1, 2, 3, 4]), dup: [shared, shared] })), {
    buf: "AQIDBA==",
    dup: ["AQID", "AQID"],
  });

  for (const payload of [
    { big: 9007199254740992n },
    { nested: { deep: [1, { big: 0xffffffffffffffffn }] } },
    { nested: { neg: -9007199254740992n } },
    { nested: { minNeg: -0x10000000000000000n } },
    { ["__proto__"]: { big: 9007199254740992n } },
  ]) {
    const decoded = decodeCbor(encodeCbor(payload));
    assert.throws(() => encodePacket(decoded), { name: "TypeError", message: /Cannot encode bigint in CDP JSON/ });
  }

  const cycle = {};
  cycle.self = cycle;
  assert.throws(() => encodePacket(cycle), TypeError);
});
