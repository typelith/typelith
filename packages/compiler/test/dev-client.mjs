// Independent TCP client for gateway/host tests. Verify the server transcript
// and every outbound record with Node's HKDF and HMAC implementations.
import assert from "node:assert/strict";
import { once } from "node:events";
import { connect } from "node:net";
import { createHmac, hkdfSync, randomBytes } from "node:crypto";
import { encodeCbor, decodeCbor } from "../src/driver/hot-reload/dev-cbor.ts";

const domain = Buffer.from("lith-dev-v1");
const hmac = (key, data) => createHmac("sha256", key).update(data).digest();

export function frame(key, seq, body) {
  const prefix = Buffer.alloc(12);
  prefix.writeBigUInt64BE(BigInt(seq));
  prefix.writeUInt32BE(body.length, 8);
  const bytes = Buffer.concat([prefix, body]);
  return Buffer.concat([bytes.subarray(8), hmac(key, bytes)]);
}

export function challenge(key) {
  const nonce = randomBytes(32);
  const proof = (stage, bytes) => hmac(key, Buffer.concat([domain, Buffer.of(stage), bytes]));
  return {
    first: Buffer.concat([nonce, proof(1, nonce)]),
    verify(response) {
      const transcript = Buffer.concat([nonce, response.subarray(0, 32)]);
      assert.deepEqual(response.subarray(32), proof(2, transcript));
      const keys = Buffer.from(hkdfSync("sha256", key, transcript, domain, 64));
      return { final: proof(3, transcript), c2s: keys.subarray(0, 32), s2c: keys.subarray(32) };
    },
  };
}

export async function devClient(endpoint, key) {
  const { hostname, port } = new URL(endpoint);
  const stream = connect(Number(port), hostname);
  await once(stream, "connect");
  stream.setNoDelay(true);
  const iterator = stream[Symbol.asyncIterator]();
  let rest = Buffer.alloc(0);
  async function exact(length) {
    while (rest.length < length) {
      const next = await iterator.next();
      assert.equal(next.done, false, "truncated dev transport record");
      rest = Buffer.concat([rest, next.value]);
    }
    const out = rest.subarray(0, length);
    rest = rest.subarray(length);
    return out;
  }
  const client = challenge(Buffer.from(key, "hex"));
  stream.write(client.first.subarray(0, 3));
  stream.write(client.first.subarray(3));
  const { final, c2s, s2c } = client.verify(await exact(64));
  stream.write(final);
  let rx = 0, tx = 0;
  return {
    stream,
    get buffered() { return rest.length + stream.readableLength; },
    send(packet) { stream.write(frame(c2s, tx++, encodeCbor(packet))); },
    end() {
      stream.write(frame(c2s, tx++, encodeCbor({ version: 1, type: "dev.close" })));
      stream.end(frame(c2s, tx++, Buffer.alloc(0)));
    },
    async read() {
      const header = await exact(4);
      const length = header.readUInt32BE();
      assert.ok(length <= 16 * 1024 * 1024);
      const body = await exact(length);
      const mac = await exact(32);
      assert.deepEqual(Buffer.concat([header, body, mac]), frame(s2c, rx++, body));
      return length === 0 ? null : decodeCbor(body);
    },
  };
}

export const hotHello = { version: 1, type: "dev.hello", role: "hot", hotEpoch: 0 };
export const hotArena = { version: 1, type: "dev.hotArena", hotVersion: 1, base: 4096, size: 4096,
  page: 4096, next: 4096, symbols: [] };

export async function echoHot() {
  const env = process.env;
  assert.equal(env.LITH_DEV_HOT, "1");
  assert.ok(process.stdin && process.stdout && process.stderr);
  const peer = await devClient(env.LITH_DEV_ENDPOINT, env.LITH_DEV_KEY);
  peer.send(hotHello);
  assert.deepEqual(await peer.read(), { version: 1, type: "dev.ready" });
  peer.send(hotArena);
  assert.deepEqual(await peer.read(), { version: 1, type: "dev.run" });
  const packet = await peer.read();
  if (packet.upper) packet.data = packet.data.toUpperCase();
  peer.send(packet);
  peer.end();
}

export async function launchHot(t, start) {
  const { InspectorGateway } = await import("../src/driver/inspector/gateway.ts");
  const { listenInspector } = await import("../../host-node/src/inspector.mjs");
  const gateway = await InspectorGateway.open(listenInspector, 0, "tcp://127.0.0.1:0", "", false, false);
  t.after(() => gateway.close());
  const env = { ...process.env, LITH_DEV_ENDPOINT: gateway.endpoint, LITH_DEV_KEY: gateway.key, LITH_DEV_HOT: "1" };
  const app = start(process.execPath, ["--input-type=module", "-e", "import {echoHot} from " + JSON.stringify(import.meta.url) + "; await echoHot()"], env);
  t.after(() => app.kill());
  const channel = gateway.channel;
  assert.deepEqual(await channel.read(5000), hotHello);
  await channel.write({ version: 1, type: "dev.ready" });
  assert.deepEqual(await channel.read(5000), hotArena);
  await channel.write({ version: 1, type: "dev.run" });
  return { app, channel, env, gateway };
}
