import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { connect } from "node:net";
import { mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { caseBinary, mainAsCase } from "./support/case-binary.mjs";

const cwd = fileURLToPath(new URL("../../../", import.meta.url));
const run = promisify(execFile);
const source = side => "tests/network/ws-" + side + ".ts";
const programs = caseBinary(Object.fromEntries(["client", "server", "binary", "close"].map(side =>
  [side, mainAsCase(readFileSync(join(cwd, source(side)), "utf8"))])), { args: ["--jobs", "4", "--release"] });

// Tiny wire vectors only. Split the UTF-8 scalar across fragments with an intervening ping.
function frame(tag, bytes, mask) {
  const key = mask ? randomBytes(4) : Buffer.alloc(0);
  return Buffer.concat([Buffer.from([tag, bytes.length | (mask ? 128 : 0)]), key,
    Buffer.from(bytes.map((b, i) => b ^ (key[i % 4] ?? 0)))]);
}
function pipeline(socket, head, half, mask) {
  const first = frame(1, [0xe2], mask);
  const rest = Buffer.concat([frame(0x89, [42], mask), frame(0x80, [0x82, 0xac], mask)]);
  const cut = half ? 1 : first.length;
  socket.write(Buffer.concat([Buffer.from(head), first.subarray(0, cut)]));
  setTimeout(() => socket.write(Buffer.concat([first.subarray(cut), rest])), 10);
}
const close = [3, 232, ...Buffer.from("done")];
async function probe(file, args) {
  const server = createServer();
  const sockets = new Set();
  const paths = [];
  server.on("upgrade", (req, socket) => {
    sockets.add(socket);
    socket.on("error", () => {});
    paths.push(req.url);
    if (req.url === "/redirect") {
      socket.end("HTTP/1.1 302 Found\r\nLocation: /full\r\nContent-Length: 0\r\n\r\n");
      return;
    }
    const accept = createHash("sha1").update(req.headers["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
    const protocol = req.url === "/invalid" ? "unknown" : "chat";
    const head = "HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Accept: " + accept + "\r\nSec-WebSocket-Protocol: " + protocol + "\r\n\r\n";
    if (req.url === "/invalid") { socket.end(head); return; }
    const pressure = req.url === "/pressure";
    if (pressure) {
      socket.pause();
      socket.write(head);
      setTimeout(() => socket.resume(), 40);
    } else pipeline(socket, head, req.url === "/half", false);
    let input = Buffer.alloc(0);
    let pong = false;
    socket.on("data", chunk => {
      input = Buffer.concat([input, chunk]);
      while (input.length >= 2) {
        assert.ok(input[1] & 128);
        const n = input[1] & 127;
        if (pressure && input[0] === 0x82) {
          assert.equal(n, 127);
          if (input.length < 14) break;
          assert.equal(input.readBigUInt64BE(2), 1048577n);
          if (input.length < 14 + 1048577) break;
          input = input.subarray(14 + 1048577);
          continue;
        }
        if (input.length < 6 + n) break;
        const bytes = [...input.subarray(6, 6 + n)].map((v, i) => v ^ input[2 + i % 4]);
        if (pressure && input[0] === 0x81) {
          assert.deepEqual(bytes, [...Buffer.from("ready")]);
          socket.write(frame(0x82, [1, 2, 3], false));
        } else if (input[0] === 0x8a) {
          assert.equal(pong, false);
          assert.deepEqual(bytes, [42]);
          pong = true;
        } else {
          assert.equal(input[0], 0x88);
          assert.equal(pong, !pressure);
          assert.deepEqual(bytes, close);
          socket.end(frame(0x88, close, false));
        }
        input = input.subarray(6 + n);
      }
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const { stdout } = await run(file, [...args, "ws://127.0.0.1:" + server.address().port], { cwd, timeout: 15000 });
    assert.deepEqual(paths, ["/full", "/half", "/pressure", "/redirect", "/invalid"]);
    return stdout.trimEnd().split("\n");
  } finally {
    for (const socket of sockets) socket.destroy();
    server.close();
  }
}

test("WebSocket client matches Node for pipelined fragments, pong, close and rejected upgrades", async () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), "ws-client-"));
  const dir = tmp.path;
  const ref = join(dir, "node.mts");
  writeFileSync(ref, readFileSync(join(cwd, source("client")), "utf8").replace('"lith:process"', '"node:process"'));
  const expected = await probe(process.execPath, [ref]);
  const ok = ["open chat blob", "message €", "close 1000 done true"];
  const failed = ["error", "close 1006  false"];
  // Over the old 1 MiB limit and within the 16 MiB one: the same as Node.
  const result = [...ok, ...ok, ok[0], "accepted", "blob true 3 0", ok[2], ...failed, ...failed];
  assert.deepEqual(expected, result);
  assert.deepEqual(await probe(programs.exe("client"), ["client"]), result);
});

async function exchange(port, path, status) {
  const socket = connect(port, "127.0.0.1");
  socket.setTimeout(5000, () => socket.destroy(new Error("upgrade timeout")));
  const head = "GET /" + path + " HTTP/1.1\r\nHost: localhost\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: " + randomBytes(16).toString("base64") + "\r\nSec-WebSocket-Protocol: chat\r\n\r\n";
  if (status === 101) pipeline(socket, head, path === "half", true);
  else socket.write(head);
  let data = Buffer.alloc(0);
  const expected = Buffer.concat([frame(0x8a, [42], false), frame(0x81, [...Buffer.from("€")], false)]);
  for await (const chunk of socket) {
    data = Buffer.concat([data, chunk]);
    const end = data.indexOf("\r\n\r\n");
    if (end === -1) continue;
    assert.equal(data.toString("ascii", 9, 12), String(status));
    if (status !== 101) return;
    assert.match(data.toString("ascii", 0, end), /sec-websocket-protocol: chat/i);
    const body = data.subarray(end + 4);
    if (body.length === expected.length) {
      assert.deepEqual(body, expected);
      socket.write(frame(0x88, close, true));
    }
    if (body.length > expected.length) {
      assert.deepEqual(body, Buffer.concat([expected, frame(0x88, close, false)]));
      return;
    }
  }
  assert.fail("incomplete response");
}

test("WebSocket server delays 101, and preserves masked read-ahead", async () => {
  let child;
  try {
    child = spawn(programs.exe("server"), ["server"], { cwd });
    const exited = once(child, "exit");
    let output = "";
    child.stdout.on("data", b => { output += b; });
    const [line] = await Promise.race([once(child.stdout, "data"), exited.then(() => assert.fail("server exited"))]);
    const port = Number(line.toString().trim().split(" ")[1]);
    await exchange(port, "reject", 403);
    await exchange(port, "throw", 500);
    await exchange(port, "full", 101);
    await exchange(port, "half", 101);
    assert.equal((await exited)[0], 0);
    assert.deepEqual(output.trimEnd().split("\n").slice(1), ["closed 1000 done true 3", "closed 1000 done true 3"]);
  } finally {
    if (child?.exitCode === null) child.kill();
  }
});

test("Blob writes retain order and binaryType is observed at dispatch", async () => {
  const { stdout } = await run(programs.exe("binary"), ["binary"], { cwd, timeout: 15000 });
  assert.deepEqual(stdout.trimEnd().split("\n"), ["blob 1", "after", "view 66", "buffer 67", "1000 true"]);
});

// Run tests/network/ws-close.ts on Node and on lith against the same raw
// server. /drain answers the upgrade with a pipelined Close: every frame sent in
// onopen must still reach the server before the reply Close. /flood fills the
// mailbox while the client is CLOSING and calls close() again.
async function closing(file, args) {
  const server = createServer();
  const sockets = new Set();
  const wire = [];
  const bye = [3, 232, ...Buffer.from("bye")];
  const reply = (tag, bytes) => Buffer.concat([Buffer.from(bytes.length < 126 ? [tag, bytes.length] : [tag, 126, bytes.length >> 8, bytes.length & 255]), Buffer.from(bytes)]);
  server.on("upgrade", (req, socket) => {
    sockets.add(socket);
    socket.on("error", () => {});
    const accept = createHash("sha1").update(req.headers["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
    const head = Buffer.from("HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Accept: " + accept + "\r\n\r\n");
    const drain = req.url === "/drain" || req.url === "/late";
    socket.write(drain ? Buffer.concat([head, reply(0x88, bye)]) : head);
    const got = [req.url];
    wire.push(got);
    let input = Buffer.alloc(0);
    socket.on("data", chunk => {
      input = Buffer.concat([input, chunk]);
      for (;;) {
        if (input.length < 2) return;
        assert.ok(input[1] & 128);
        let n = input[1] & 127, at = 2;
        if (n === 126) { if (input.length < 4) return; n = input.readUInt16BE(2); at = 4; }
        else if (n === 127) { if (input.length < 10) return; n = Number(input.readBigUInt64BE(2)); at = 10; }
        if (input.length < at + 4 + n) return;
        const key = input.subarray(at, at + 4);
        const bytes = Buffer.from(input.subarray(at + 4, at + 4 + n).map((v, i) => v ^ key[i % 4]));
        const op = input[0] & 15;
        input = input.subarray(at + 4 + n);
        // Only the code of a reply Close is compared: RFC 6455 lets the reason differ (Node drops it).
        got.push(op === 1 ? "text " + bytes : op === 2 ? "binary " + n : op === 8 ? "close " + bytes.readUInt16BE(0) : "op " + op);
        if (op === 1 && String(bytes) === "go") for (let i = 0; i < 40; i++) socket.write(reply(0x81, [...Buffer.from(String(i))]));
        if (op === 8) {
          const end = () => socket.end(drain ? undefined : reply(0x88, [...bytes]));
          // /late keeps the connection open after the reply so a CLOSING client can try a send.
          if (req.url === "/late") setTimeout(end, 150); else end();
        }
      }
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const { stdout } = await run(file, [...args, "ws://127.0.0.1:" + server.address().port], { cwd, timeout: 15000 });
    return { stdout: stdout.trimEnd().split("\n"), wire };
  } finally {
    for (const socket of sockets) socket.destroy();
    server.close();
  }
}

test("WebSocket drains queued frames before the reply Close and ignores close() while CLOSING (Node reference)", async () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), "ws-close-"));
  const dir = tmp.path;
  const ref = join(dir, "node.mts");
  writeFileSync(ref, readFileSync(join(cwd, source("close")), "utf8").replace('"lith:process"', '"node:process"'));
  const expected = await closing(process.execPath, [ref]);
  assert.deepEqual(expected.wire, [
    ["/drain", "text m1", "binary 3", "binary 70000", "text m4", "close 1000"],
    ["/flood", "text go", "close 1000"],
    // A send after the peer's Close is discarded, never written behind the reply Close.
    ["/late", "close 1000"],
  ]);
  const lines = [
    "open 1", "close 1000 bye true 3 0", "closed 3",
    "open 1", "message 0 1", "invalid InvalidAccessError", "closing 2", "close 1000 done true 3 0", "closed 3",
    "open 1", "late closing true", "late buffered 0", "close 1000 bye true 3 0", "closed 3",
  ];
  assert.deepEqual(expected.stdout, lines);
  // S07 / W4-C, declared deviation: WHATWG WebSockets send() adds the byte length of a send() made in CLOSING / CLOSED to
  // bufferedAmount ("late" = 4 bytes); Node's undici client keeps 0. The spec is the truth, so lith differs from the Node
  // reference in exactly that one line and in nothing else.
  const lith = await closing(programs.exe("close"), ["close"]);
  assert.deepEqual(lith.wire, expected.wire);
  assert.deepEqual(lith.stdout, lines.map(line => line === "late buffered 0" ? "late buffered 4" : line));
});
