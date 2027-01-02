import { test } from "node:test";
import assert from "node:assert/strict";
import { scan } from "../src/host/web.ts";

const key = { service: "battery_service", characteristic: "battery_level" };
async function choose(characteristic, timeoutMs = 1000) {
  const device = Object.assign(new EventTarget(), {
    id: "sensor",
    gatt: {
      connect() { return this; },
      disconnect() { device.closed = (device.closed ?? 0) + 1; },
      getPrimaryService() { return { getCharacteristic: () => characteristic }; },
    },
  });
  navigator.bluetooth = { requestDevice(opts) {
    assert.deepEqual(opts.filters, [{ services: [key.service] }]);
    return device;
  } };
  await using feed = scan({ services: [key.service], timeoutMs });
  const [selected] = await Array.fromAsync(feed);
  return { device, selected };
}

test("GATT serializes commands, snapshots writes and respects DataView bounds", async () => {
  const order = [];
  const ready = Promise.withResolvers();
  const { selected, device } = await choose({
    readValue() { order.push("read"); return ready.promise; },
    writeValueWithResponse(bytes) { order.push(...bytes); },
  });
  const connection = await selected.connect();
  const read = connection.read(key);
  const bytes = Uint8Array.of(5);
  const write = connection.write(key, bytes);
  bytes[0] = 9;
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(order, ["read"]);
  ready.resolve(new DataView(Uint8Array.of(0, 8, 0).buffer, 1, 1));
  assert.deepEqual(await read, Uint8Array.of(8));
  await write;
  assert.deepEqual(order, ["read", 5]);
  await connection.close();
  await connection[Symbol.asyncDispose]();
  assert.equal(device.closed, 1);
});

test("30 s without an answer, however long the scan was to take, retires queued operations, and a late result cannot cross epochs", async t => {
  let reads = 0;
  const late = Promise.withResolvers();
  const { device, selected } = await choose({
    readValue() { return ++reads === 1 ? late.promise : new DataView(Uint8Array.of(2).buffer); },
  }, 20);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const first = await selected.connect();
  const refused = Promise.all([first.read(key), first.read(key)].map(p => assert.rejects(p, { code: "HARDWARE_UNAVAILABLE" })));
  await new Promise(resolve => setImmediate(resolve));
  t.mock.timers.tick(29_999);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(device.closed, undefined);
  t.mock.timers.tick(1);
  await refused;
  assert.equal(reads, 1);
  assert.equal(device.closed, 1);
  await using second = await selected.connect();
  late.resolve(new DataView(Uint8Array.of(1).buffer));
  assert.deepEqual(await second.read(key), Uint8Array.of(2));
});

test("short UUIDs reach the browser whole", async () => {
  const asked = [], full = short => `0000${short}-0000-1000-8000-00805f9b34fb`;
  const gatt = { connect() { return this; }, disconnect() {},
    getPrimaryService(id) { asked.push(id); return { getCharacteristic: id => { asked.push(id); return { readValue: () => new DataView(new ArrayBuffer(1)) }; } }; } };
  navigator.bluetooth = { requestDevice(options) { asked.push(...options.filters[0].services); return Object.assign(new EventTarget(), { id: "s", gatt }); } };
  const [device] = await Array.fromAsync(scan({ services: ["180F"] }));
  await using connection = await device.connect();
  await connection.read({ service: "180f", characteristic: "2A19" });
  assert.deepEqual(asked, [full("180f"), full("180f"), full("2a19")]);
});

test("scan returns a feed at once, throws errors on first read, and ends on abort", async () => {
  delete navigator.bluetooth;
  const unsupportedFeed = scan();
  await assert.rejects(unsupportedFeed[Symbol.asyncIterator]().next(), { code: "UNSUPPORTED_OS" });

  let calls = 0;
  const pending = Promise.withResolvers();
  navigator.bluetooth = { requestDevice() { calls++; return pending.promise; } };
  const preAborted = scan({ signal: AbortSignal.abort() });
  assert.equal((await preAborted[Symbol.asyncIterator]().next()).done, true);
  assert.equal(calls, 0, "pre-aborted scan never opens chooser");

  const caller = new AbortController();
  const active = scan({ signal: caller.signal });
  assert.equal(calls, 1);
  const next = active[Symbol.asyncIterator]().next();
  caller.abort();
  assert.equal((await next).done, true);

  navigator.bluetooth = { async requestDevice() { throw new DOMException("cancelled", "NotFoundError"); } };
  assert.deepEqual(await Array.fromAsync(scan()), [], "closing the chooser ends the feed empty without an error");
});
