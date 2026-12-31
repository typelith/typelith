// The gateway of `lith dev` lives in the program, its sockets in a worker (src/inspector.ts, src/inspector-worker.ts).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempDisposableSync, realpathSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { nativeLith } from "../../../tools/lib/native-lith.mjs";

const source = name => new URL("../src/" + name, import.meta.url);

/** The worker with the runtime replaced: `connect(path)` gives a socket that is still connecting, as upgradeWebSocket does. `gateway(notice, post)`
 * hears each message and answers at once. */
async function worker(gateway) {
  const heard = [], sockets = [];
  let deliver, handler;
  globalThis.inspectorWorkerTest = {
    parentPort: {
      on: (_, listener) => { deliver = data => listener(data); },
      postMessage(notice) { heard.push(notice); gateway(notice, data => deliver(data)); },
    },
    serve: async (_, run) => { handler = run; return { port: 1 }; },
    upgradeWebSocket() {
      const socket = {
        state: "connecting", sent: [],
        send(text) { if (this.state === "connecting") throw Error("WebSocket is connecting"); this.sent.push(text); },
        close() { this.state = "closed"; this.onclose?.(); },
        open() { this.state = "open"; this.onopen?.(); },
      };
      sockets.push(socket);
      return { socket, response: "101" };
    },
  };
  const from = "const { parentPort, serve, upgradeWebSocket } = globalThis.inspectorWorkerTest;";
  const stubs = {
    "lith:worker": from + "export { parentPort }; export const workerData = { port: 0, endpoint: 'tcp://127.0.0.1:0' };",
    "lith:http": from + "export { serve, upgradeWebSocket };",
    "lith:net": "export const listenTcp = async () => ({ port: 2, accept: () => new Promise(() => {}) });",
    "lith:crypto": "export const randomBytes = n => new Uint8Array(n), timingSafeEqual = () => true, sha256 = { hmac: () => new Uint8Array(32) };",
  };
  const hooks = registerHooks({ resolve: (name, context, next) => name in stubs
    ? { url: "data:text/javascript," + encodeURIComponent(stubs[name]), shortCircuit: true } : next(name, context) });
  try { await import(source("inspector-worker.ts").href); } finally { hooks.deregister(); }
  while (!handler) await new Promise(setImmediate);
  const request = path => handler({ url: "http://127.0.0.1" + path, headers: new Headers() });
  return { heard, async connect(path) { assert.equal(await request(path), "101"); return sockets.at(-1); } };
}

test("a gateway that answers at once loses nothing, and a socket that never opens is no client", async () => {
  const { heard, connect } = await worker((notice, post) => {
    if (notice.path !== undefined) post({ id: notice.id, status: 101 });
    if (notice.open) for (const text of ["1", "2", "3"]) post({ id: notice.id, text });
  });
  const socket = await connect("/a");
  assert.equal(heard.some(notice => notice.open), false, "the gateway hears of a client that can be written to");
  socket.open();
  assert.deepEqual(socket.sent, ["1", "2", "3"]);
  assert.equal(heard.filter(notice => notice.open).length, 1);

  const opened = heard.length, gone = await connect("/b");
  gone.onerror?.();
  gone.close();
  assert.equal(heard.slice(opened).some(notice => notice.open), false);
  assert.deepEqual(heard.at(-1), { id: heard.at(-2).id }, "its end is told");
  assert.deepEqual(socket.sent, ["1", "2", "3"], "the other client goes on");
});

test("clients of a gateway that answers at once, and clients that leave before they are connected", { timeout: 300000 }, () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), "lith-inspector-worker-"));
  const dir = realpathSync(tmp.path), file = join(dir, "main.ts");
  writeFileSync(join(dir, "package.json"), '{"type":"module"}');
  writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({ extends: fileURLToPath(new URL("../../tsconfig/tsconfig.json", import.meta.url)), compilerOptions: { noEmit: true, allowImportingTsExtensions: true, lib: ["esnext", "lith.web", "lith"] }, files: ["main.ts"] }));
  writeFileSync(file, `
import { connect } from "lith:sockets";
import { Worker } from "lith:worker";
import type { Delivery, Notice } from ${JSON.stringify(fileURLToPath(source("inspector.ts")))};
let most = 0;
const live = new Set<number>();
const worker = new Worker(new URL(${JSON.stringify(relative(dir, fileURLToPath(source("inspector-worker.ts"))))}, import.meta.url), { workerData: { port: 0, endpoint: "tcp://127.0.0.1:0" } });
const port = await new Promise<number>((resolve, reject) => {
  const post = (message: Delivery): void => worker.postMessage(message);
  worker.on("error", reject);
  worker.on("message", data => {
    const { id, server, path, open, text } = data as Notice;
    if (server) resolve(server.port);
    else if (path !== undefined) post({ id, status: 101 });
    else if (open) {
      live.add(id);
      most = Math.max(most, live.size);
      for (const n of ["1", "2", "3"]) post({ id, text: text! + n });
    } else if (text !== undefined) post({ id, text });
    else live.delete(id);
  });
});
const request = new TextEncoder().encode("GET /gone HTTP/1.1\\r\\nHost: 127.0.0.1:" + port + "\\r\\nConnection: Upgrade\\r\\nUpgrade: websocket\\r\\n" +
  "Sec-WebSocket-Version: 13\\r\\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\\r\\n\\r\\n");
async function leave(): Promise<void> {
  const socket = connect({ hostname: "127.0.0.1", port }), writer = socket.writable.getWriter();
  await writer.write(request);
  await socket.close();
}
function talk(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket("ws://127.0.0.1:" + port + path), got: string[] = [];
    socket.onopen = () => socket.send("end");
    socket.onmessage = event => { got.push(String(event.data)); if (event.data === "end") socket.close(); };
    socket.onclose = () => resolve(got.join());
    socket.onerror = () => reject(Error("the client of " + path + " failed after " + got.join()));
  });
}
for (let round = 0; round < 50; round++) {
  const paths = [0, 1, 2, 3].map(i => "/" + round + "-" + i + ":");
  const [said] = await Promise.all([Promise.all(paths.map(talk)), leave(), leave()]);
  said.forEach((text, i) => { const p = paths[i]!; if (text !== [p + 1, p + 2, p + 3, "end"].join()) throw Error("got " + text); });
}
while (live.size > 0) await new Promise<void>(resolve => setTimeout(() => resolve(), 10));
await worker.terminate();
console.log("200 clients, at once " + (most > 1));
`);
  const exe = join(dir, "main"), built = spawnSync(nativeLith(), ["build", file, "-o", exe], { cwd: dir, encoding: "utf8" });
  assert.equal(built.status, 0, built.stderr);
  const run = spawnSync(exe, [], { cwd: dir, encoding: "utf8" });
  // A client that has left before the upgrade fails its own request, of which serve tells; nothing else may be said
  const other = run.stderr.split("\n").filter(line => line !== "serve: the handler failed: TypeError: Expected an active server request");
  assert.deepEqual([run.status, run.stdout, other], [0, "200 clients, at once true\n", [""]]);
});
