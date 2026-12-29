import "../inspector/inspect-profile.mjs";
import { project, attachTarget } from "../inspector/inspect-harness.mjs";
import assert from "node:assert/strict";
import { once } from "node:events";
import { writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { test } from "node:test";
import { gzipSync, brotliCompressSync, deflateSync } from "node:zlib";

// Run after lith-native.mjs inspect-archive.

test("Network records the real dev process across redirects, streams, WS and SSE", { timeout: 240000 }, async t => {
  const plain = '{"message":"hello 世界"}';
  const compressed = gzipSync(plain);
  let attempts = 0, barrier;
  const server = createServer((req, res) => {
    switch (req.url) {
      case "/redirect": return res.writeHead(302, { location: "/gzip" }).end();
      case "/gzip": {
        res.writeHead(200, { "content-type": "application/json", "content-encoding": "gzip", "content-length": compressed.length });
        res.write(compressed.subarray(0, 7));
        setTimeout(() => res.end(compressed.subarray(7)), 100);
        return;
      }
      case "/br": case "/deflate": {
        res.setHeader("content-encoding", req.url.slice(1));
        res.setHeader("content-type", "application/json");
        return res.end((req.url === "/br" ? brotliCompressSync : deflateSync)(plain));
      }
      case "/barrier": barrier = res; return;
      case "/binary": res.setHeader("content-type", "application/octet-stream"); return res.end(Buffer.from([0, 255]));
      case "/bomb": res.setHeader("content-encoding", "gzip"); return res.end(gzipSync(Buffer.alloc((8 << 20) + 1)));
      case "/broken":
        res.writeHead(200, { "content-length": 20 });
        res.write("partial");
        setTimeout(() => res.destroy(), 50);
        return;
      case "/empty": return res.writeHead(204).end();
      case "/stream": res.write("one"); setTimeout(() => res.end("two"), 100); return;
      case "/events":
        res.setHeader("content-type", "text/event-stream");
        return res.end("retry: 20\nid: " + (++attempts) + "\ndata: hello\ndata: world\n\n" +
          (attempts === 2 ? "id: 3\ndata: canceled by listener\n\n" : "data: incomplete"));
      case "/cancel": res.write("open"); return;
      case "/offline": assert.fail("offline request reached server"); break;
      default: res.setHeader("content-type", "application/json"); res.end(plain);
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.close(); server.closeAllConnections(); });
  const base = "http://127.0.0.1:" + server.address().port;
  const { dir, entry } = project(t, "inspect-network", undefined, "app.ts");
  writeFileSync(join(dir, "worker.ts"), `
import { parentPort } from "lith:worker";
fetch("${base}/worker").then(r => r.text()).then(s => parentPort!.postMessage(s));`);
  writeFileSync(entry, `
import { serve, upgradeWebSocket } from "lith:http";
import { Worker } from "lith:worker";
const base = "${base}";
async function main(): Promise<void> {
  const worker = new Worker(new URL("./worker.ts", import.meta.url));
  worker.on("message", m => console.log("worker", String(m)));
  for (const path of ["/redirect", "/small", "/empty", "/stream", "/br", "/deflate", "/binary", "/bomb"]) {
    const r = await fetch(base + path);
    console.log(path, (await r.arrayBuffer()).byteLength);
  }
  try { await (await fetch(base + "/broken")).text(); } catch { console.log("broken"); }
  const cancel = await fetch(base + "/cancel");
  await cancel.body!.cancel();
  const alive = setInterval(() => {}, 1000); // a program that only waits to connect again ends
  const es = new EventSource(base + "/events");
  await new Promise<void>(resolve => {
    es.onmessage = (event: MessageEvent): void => {
      if (event.lastEventId === "2") { es.close(); clearInterval(alive); resolve(); }
    };
  });
  const server = await serve({ port: 0 }, req => {
    const upgraded = upgradeWebSocket(req);
    upgraded.socket.onmessage = event => upgraded.socket.send(event.data);
    return upgraded.response;
  });
  const socket = new WebSocket("ws://127.0.0.1:" + server.port + "/echo");
  await new Promise<void>((resolve, reject) => {
    socket.onopen = () => socket.send("hello");
    socket.onmessage = e => { console.log("echo", e.data); socket.close(1000, "done"); };
    socket.onclose = () => resolve();
    socket.onerror = () => reject(new Error("WebSocket failed"));
  });
  await server.close();
  console.log("ready");
  await (await fetch(base + "/barrier")).text();
  await fetch(base + "/offline").catch(() => console.log("offline"));
  setTimeout(() => {}, 1500);
}
main();`);
  const { request: send, call, packets, exit, until, stdout } = await attachTarget(t, entry);
  t.after(() => console.log(packets.map(p => p.method ?? p.error ?? p.id)));
  const events = name => packets.filter(p => p.method === "Network." + name).map(p => p.params);
  await call("Runtime.enable");
  await until(() => packets.some(p => p.method === "Runtime.executionContextCreated"));
  await call("Network.enable");
  await call("Target.setAutoAttach", { autoAttach: true, flatten: true, waitForDebuggerOnStart: true });
  const rates = { latency: 0, uploadThroughput: -1, downloadThroughput: -1 };
  const rules = await call("Network.emulateNetworkConditionsByRule", { offline: false,
    matchedNetworkConditions: [{ ...rates, urlPattern: "*/small", latency: 50 }] });
  assert.equal(rules.ruleIds.length, 1);
  await call("Network.overrideNetworkState", { ...rates, offline: true });
  await call("Runtime.runIfWaitingForDebugger");
  const worker = await until(() => packets.find(p => p.method === "Target.attachedToTarget")?.params.sessionId);
  await call("Network.enable", {}, worker);
  await call("Runtime.runIfWaitingForDebugger", {}, worker);
  await until(() => stdout().includes("ready") && stdout().includes("worker ") && barrier);
  await call("Network.emulateNetworkConditions", { ...rates, offline: true });
  const request = path => events("requestWillBeSent").find(e => e.request.url === base + path);
  const id = path => request(path).requestId;
  assert.equal(id("/redirect"), id("/gzip"));
  assert.equal(request("/gzip").redirectResponse.status, 302);
  assert.notEqual(id("/worker").split(".")[1], id("/small").split(".")[1]);
  assert.match(stdout(), new RegExp("/redirect " + compressed.length));
  assert.match(stdout(), /echo hello/);
  for (const [path, body] of Object.entries({ "/gzip": plain, "/br": plain, "/deflate": plain, "/small": plain, "/empty": "", "/stream": "onetwo" })) {
    assert.deepEqual(await call("Network.getResponseBody", { requestId: id(path) }), { body, base64Encoded: false });
  }
  assert.deepEqual(await call("Network.getResponseBody", { requestId: id("/binary") }), { body: "AP8=", base64Encoded: true });
  for (const path of ["/bomb", "/broken", "/cancel"]) {
    const reply = await send("Network.getResponseBody", { requestId: id(path) });
    assert.equal(reply.error.code, -32002);
    assert.match(reply.error.message, path === "/bomb" ? /inflation/ : /failed|canceled/);
  }
  assert.ok(events("loadingFailed").some(e => e.requestId === id("/broken") && !e.canceled));
  const timing = events("responseReceived").find(e => e.requestId === id("/small")).response.timing;
  assert.equal(timing.dnsStart, -1);
  assert.ok(timing.receiveHeadersEnd >= 50);
  const gz = events("dataReceived").filter(e => e.requestId === id("/gzip"));
  assert.equal(gz.reduce((a, e) => a + e.dataLength, 0), Buffer.byteLength(plain));
  assert.equal(gz.reduce((a, e) => a + e.encodedDataLength, 0), compressed.length);
  const sse = events("eventSourceMessageReceived");
  assert.deepEqual(sse.map(e => [e.eventName, e.eventId, e.data]), [["message", "1", "hello\nworld"], ["message", "2", "hello\nworld"]]);
  assert.notEqual(sse[0].requestId, sse[1].requestId);
  assert.equal(events("webSocketHandshakeResponseReceived").length, 2);
  for (const name of ["webSocketFrameSent", "webSocketFrameReceived"]) {
    assert.deepEqual(events(name).map(e => e.response.payloadData), ["hello", "hello"]);
  }
  barrier.end("go");
  await until(() => stdout().includes("offline"));
  // stdout and inspector events travel over independent sockets. The
  // earlier failed requests can already be in the queue before this one.
  const offline = await until(() => request("/offline"));
  await until(() => events("loadingFailed").some(e => e.requestId === offline.requestId));
  await call("Network.disable");
  assert.deepEqual(await exit, [0, null]);
  const terminal = [...events("loadingFinished"), ...events("loadingFailed")];
  for (const e of events("requestWillBeSent")) {
    assert.match(e.requestId, /^\d+\.\d+\.\d+$/);
    assert.equal(terminal.filter(t => t.requestId === e.requestId).length, 1, e.request.url);
  }
  assert.ok(events("loadingFailed").some(e => e.requestId === id("/cancel") && e.canceled));
});
