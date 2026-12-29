// EventSource sends Last-Event-ID as UTF-8 (WHATWG HTML 9.2.3). Not compared with Node: its own EventSource cannot send
// an id outside Latin-1.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { it } from "node:test";

export const cases = { "eventsource-id": `import { env } from "lith:process";
export function run() {
  const alive = setInterval(() => {}, 1000); // waiting to reconnect does not keep the program running
  const es = new EventSource(env["URL"]!);
  es.onmessage = (e: MessageEvent): void => {
    console.log(JSON.stringify([e.data, e.lastEventId]));
    if (e.data === "end") { es.close(); clearInterval(alive); }
  };
}
`,
  "eventsource-burst": `import { env } from "lith:process";
export function run() {
  const es = new EventSource(env["URL"]!);
  let next = 0, order = true, turns = 0;
  es.onmessage = (e: MessageEvent): void => {
    if (e.data !== String(next++)) order = false;
    if (turns !== next - 1) order = false; // a microtask of the listener before ran first
    queueMicrotask(() => { turns++; });
    if (next === 20000) { es.close(); console.log(order, turns); }
  };
}
` };
const NUL = "\u0000";
// what each connection answers, and the id the next one must send (undefined: no header)
const steps = [
  ["id: 北京\ndata: a\n\n", "北京"],
  ["id: é\ndata: b\n\n", "é"],
  [`id: x${NUL}y\ndata: c\n\n`, "é"],
  ["id\ndata: d\n\n", undefined],
  ["id: 🙂\ndata: e\n\n", "🙂"],
  ["data: end\n\n", undefined],
];

export function tests(c) {
  it("EventSource reconnects with the id it was given", async () => {
    const exe = c.exe("eventsource-id"); // built before the server listens: a failure leaves nothing open
    const sent = [];
    const server = createServer((req, res) => {
      const at = req.rawHeaders.findIndex((h, i) => i % 2 === 0 && h.toLowerCase() === "last-event-id");
      sent.push(at < 0 ? undefined : Buffer.from(req.rawHeaders[at + 1], "latin1").toString("utf8"));
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end("retry: 10\n" + (steps[sent.length - 1] ?? steps.at(-1))[0]);
    });
    await new Promise((done) => server.listen(0, "127.0.0.1", done));
    const child = spawn(exe, ["eventsource-id"], { env: { ...process.env, URL: `http://127.0.0.1:${server.address().port}/` }, timeout: 20000 });
    let out = "", err = "";
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { err += d; });
    const status = await new Promise((done) => child.on("close", (code, signal) => done(code ?? signal)));
    server.close();
    server.closeAllConnections();
    assert.equal(status, 0, err);
    assert.deepEqual(sent, [undefined, ...steps.slice(0, -1).map(([, id]) => id)]);
    assert.deepEqual(out.trim().split("\n").map((l) => JSON.parse(l)),
      [["a", "北京"], ["b", "é"], ["c", "é"], ["d", ""], ["e", "🙂"], ["end", "🙂"]]);
  });
  it("EventSource dispatches a burst in order with a microtask checkpoint between events", async () => {
    const exe = c.exe("eventsource-burst");
    const server = createServer((_, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(Array.from({ length: 20000 }, (_, i) => `data: ${i}\n\n`).join(""));
    });
    await new Promise((done) => server.listen(0, "127.0.0.1", done));
    const child = spawn(exe, ["eventsource-burst"], { env: { ...process.env, URL: `http://127.0.0.1:${server.address().port}/` }, timeout: 60000 });
    let out = "", err = "";
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { err += d; });
    const status = await new Promise((done) => child.on("close", (code, signal) => done(code ?? signal)));
    server.close();
    server.closeAllConnections();
    assert.deepEqual([status, out], [0, "true 19999\n"], err);
  });
}
