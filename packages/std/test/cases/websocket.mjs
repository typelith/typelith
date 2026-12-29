// WebSocket clients against a small server written here. The handlers follow HTML 8.1.8.1: a replaced one keeps its place among the
// listeners, and currentTarget is the socket. Node 26 moves it to the end and has another currentTarget, so that case is not compared with Node.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { stripTypeScriptTypes } from "node:module";
import { it } from "node:test";

const bodies = {
  url: `
  for (const bad of ["nope", "ftp://127.0.0.1/", "ws://127.0.0.1/#part", "ws://127.0.0.1/#"]) {
    try { new WebSocket(bad); console.log("made", bad); }
    catch (e) { console.log(bad, e instanceof DOMException, (e as DOMException).name); }
  }
  for (const start of ["HTTP://127.1:", "ws://127.0.0.1:"]) {
    const ws = new WebSocket(start + port);
    ws.binaryType = "arraybuffer";
    console.log(ws.url.replace(port, "PORT"));
    await new Promise<void>((done) => {
      ws.addEventListener("message", (e) => {
        const { data, origin, lastEventId } = e as MessageEvent;
        console.log(typeof data === "string" ? data : "binary", origin.replace(port, "PORT"), JSON.stringify(lastEventId));
        if (typeof data !== "string") ws.close();
      });
      ws.addEventListener("close", () => done());
    });
  }
`,
  handlers: `
  const ws = new WebSocket("ws://127.0.0.1:" + port);
  ws.binaryType = "arraybuffer";
  const log: string[] = [];
  await new Promise<void>((done) => {
    console.log(ws.onmessage, ws.onclose);
    ws.addEventListener("message", () => { log.push("before"); });
    ws.onmessage = () => { log.push("replaced"); };
    ws.addEventListener("message", () => { log.push("after"); });
    const run = (e: MessageEvent): void => {
      log.push("handler " + (e.currentTarget === ws));
      if (typeof e.data !== "string") { e.stopImmediatePropagation(); ws.close(1000, "bye"); }
    };
    ws.onmessage = run;
    console.log(ws.onmessage === run);
    ws.onopen = () => { log.push("never"); };
    ws.onopen = null;
    ws.onclose = (e) => { log.push("close " + e.code + " " + e.reason + " " + e.wasClean); done(); };
  });
  console.log(log.join("\\n"));
  let calls = 0;
  ws.onmessage = () => { calls++; };
  ws.dispatchEvent(new Event("message"));
  console.log("dispatched by hand", calls);

  const refused = new WebSocket("ws://127.0.0.1:" + port + "/refuse");
  await new Promise<void>((done) => {
    refused.onerror = () => { console.log("error", refused.readyState); };
    refused.onclose = (e) => { console.log("close", refused.readyState, e.code, e.wasClean); done(); };
  });
`,
  closing: `
  const sent = new WebSocket("ws://127.0.0.1:" + port);
  sent.binaryType = "arraybuffer";
  await new Promise<void>((done) => {
    sent.onmessage = (e) => { if (typeof e.data !== "string") sent.close(); };
    sent.onclose = (e) => { console.log("no code", e.code, JSON.stringify(e.reason), e.wasClean); done(); };
  });
  try { new WebSocket("ws://127.0.0.1:" + port, ["echo", "eCho"]); console.log("made"); }
  catch (e) { console.log("twice", (e as DOMException).name); }
  const early = new WebSocket("ws://127.0.0.1:" + port + "/silent");
  await new Promise<void>((done) => {
    early.onerror = () => { console.log("error", early.readyState); };
    early.onclose = (e) => { console.log("close", early.readyState, e.code, e.wasClean); done(); };
    early.close();
    console.log("closing", early.readyState);
  });
`,
  served: `
  const server = await serve({ port: 0 }, (request) => {
    const { socket, response } = upgradeWebSocket(request);
    socket.onmessage = () => { socket.close(); };
    return response;
  });
  const peer = new WebSocket("ws://127.0.0.1:" + server.port);
  await new Promise<void>((done) => {
    peer.onopen = () => { peer.send("go"); };
    peer.onclose = (e) => { console.log("server sent no code", e.code, e.wasClean); done(); };
  });
  await server.close();
`,
};
export const cases = Object.fromEntries(Object.entries(bodies).map(([name, body]) => ["websocket-" + name,
  (name === "served" ? `import { serve, upgradeWebSocket } from "lith:http";\n` : "") +
  `import { env } from "lith:process";\nexport async function run(): Promise<void> {\n  const port = env["PORT"]!;${body}}\n`]));

const handlers = `null null
true
before
handler true
after
before
handler true
close 1000 bye true
dispatched by hand 1
error 3
close 3 1006 false
`;

// Node 26 fires the events of a close() while CONNECTING in another order, so these are written here from the standard.
const literal = {
  handlers,
  closing: `no code 1005 "" true
twice SyntaxError
closing 2
error 3
close 3 1006 false
`,
  served: "server sent no code 1005 true\n",
};

const frame = (opcode, payload) => Buffer.concat([Buffer.from([0x80 | opcode, payload.length]), payload]);
async function start() {
  const server = createServer();
  server.on("upgrade", (req, socket) => {
    socket.on("error", () => {});
    if (req.url === "/refuse") return void socket.end("HTTP/1.1 403 Forbidden\r\ncontent-length: 0\r\nconnection: close\r\n\r\n");
    if (req.url === "/silent") return; // never answers the handshake
    const accept = createHash("sha1").update(req.headers["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nupgrade: websocket\r\nconnection: upgrade\r\nsec-websocket-accept: ${accept}\r\n\r\n`);
    socket.write(Buffer.concat([frame(1, Buffer.from("hi")), frame(2, Buffer.from([1, 2]))]));
    let got = Buffer.alloc(0);
    socket.on("data", (d) => { // the client only sends its Close: masked, shorter than 126 bytes
      got = Buffer.concat([got, d]);
      if (got.length < 6 || got.length < 6 + (got[1] & 127)) return;
      assert.equal(got[0], 0x88);
      socket.end(frame(8, Buffer.from(got.subarray(6, 6 + (got[1] & 127)).map((b, i) => b ^ got[2 + (i & 3)]))));
    });
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  return server;
}

async function output(server, command, args) {
  const child = spawn(command, args, { env: { ...process.env, PORT: String(server.address().port) }, timeout: 20000 });
  let out = "", err = "";
  child.stdout.on("data", (d) => { out += d; });
  child.stderr.on("data", (d) => { err += d; });
  const status = await new Promise((done) => child.on("close", (code, signal) => done(code ?? signal)));
  assert.equal(status, 0, err + out);
  return out;
}
export function tests(c) {
  for (const [name, body] of Object.entries(bodies)) it("WebSocket, " + name, async (t) => {
    const exe = c.exe("websocket-" + name);
    const server = await start();
    t.after(() => { server.close(); server.closeAllConnections(); });
    const expected = literal[name] ?? await output(server, process.execPath, ["--input-type=module", "-e", stripTypeScriptTypes(`const port = process.env.PORT!;${body}`)]);
    assert.equal(await output(server, exe, ["websocket-" + name]), expected);
  });
}
