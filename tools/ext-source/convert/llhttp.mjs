// llhttp request vectors (content-length, transfer-encoding, invalid) against lith:http serve over a raw socket.
// One program; every input is one vector on a fresh server: "<id>\n<request bytes in hex>".
// The expectation is what llhttp's `log` block says, read as RFC 9112 behaviour: who reaches the handler, with what,
// which status lines the client gets, and whether the server closes. It is not what llhttp's parser callbacks print.
import { readFileSync } from "node:fs";
import { join } from "node:path";

const program = `import { serve } from "lith:http";
import { connect } from "lith:sockets";
import { readFileSync } from "lith:fs";
import { env, exit } from "lith:process";

const rows = readFileSync(env["LITH_EXT_INPUT"] ?? "", "utf8").split("\\n");
const id = rows[0] ?? "";
const hex = rows[1] ?? "";
const calls: string[] = [];
let checks = 0;

function delay(ms: number): Promise<number> {
  return new Promise<number>(done => { setTimeout(() => done(-2), ms); });
}

async function main(): Promise<void> {
  const server = await serve({ port: 0, maxBody: 65536 }, async request => {
    const at = calls.length;
    calls.push("?");
    const url = new URL(request.url);
    const fields: string[] = [];
    for (const [name, value] of request.headers) {
      fields.push(name + "=" + JSON.stringify(value.length > 64 ? value.slice(0, 64) + "..." : value));
    }
    const head = request.method + " " + url.pathname + url.search + " {" + fields.join(",") + "}";
    calls[at] = head + " body=?";
    if (url.pathname === "/ignore") {
      calls[at] = head + " body=unread";
      return new Response("ok");
    }
    try {
      const body = await request.text();
      calls[at] = head + " body=" + JSON.stringify(body);
    } catch {
      calls[at] = head + " body=ERROR";
      return new Response("bad", { status: 400 });
    }
    return new Response("ok");
  });
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  const socket = connect({ hostname: "127.0.0.1", port: server.port });
  await socket.opened;
  let reply = "";
  let end = "open";
  const writer = socket.writable.getWriter();
  try {
    await writer.write(bytes);
  } catch {
    end = "write-failed";
  }
  const reader = socket.readable.getReader();
  try {
    for (;;) {
      const step = await Promise.race([
        reader.read().then(item => item.done ? null : item.value),
        delay(4000).then(() => "timeout" as const),
      ]);
      if (step === "timeout") break;
      if (step === null) { end = "closed"; break; }
      for (let i = 0; i < step.length; i++) reply += String.fromCharCode(step[i] ?? 0);
    }
  } catch {
    end = "reset";
  }
  const status: string[] = [];
  const line = /HTTP\\/1\\.[01] (\\d{3})/g;
  for (;;) {
    const found = line.exec(reply);
    if (found === null) break;
    status.push(found[1] ?? "");
  }
  console.log(id + " calls=[" + calls.join(" ; ") + "] status=" + status.join(",") + " end=" + end);
  checks++;
  console.log("checks " + checks);
  exit(0);
}
main();
`;

const FILES = { "content-length": 18, "transfer-encoding": 34, invalid: 24 };

/** The bytes a `http` block stands for: the same rewrites, in the same order, as llhttp's test/md-test.ts. */
function wire(block, at) {
  if (block.includes("${")) throw Error(`${at}: inline JavaScript is not evaluated`);
  return block.replace(/\n$/, "").replace(/\\(\r\n|\r|\n)/g, "").replace(/\r\n|\r|\n/g, "\r\n")
    .replace(/\\r/g, "\r").replace(/\\n/g, "\n").replace(/\\t/g, "\t").replace(/\\f/g, "\f")
    .replace(/\\x([0-9a-fA-F]+)/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/\\([0-7]{1,3})/g, (_, d) => String.fromCharCode(parseInt(d, 8)));
}

/** Every case of one file, in file order. */
export function blocks(text, name) {
  const out = [];
  const re = /<!-- meta=(.*?) -->\s*```http\n([\s\S]*?)```\s*```log\n([\s\S]*?)```/g;
  for (const m of text.matchAll(re)) {
    const at = `${name}#${out.length + 1}`;
    // md-test.ts reads these two escapes in the log as well.
    out.push({ id: at, meta: JSON.parse(m[1]), http: wire(m[2], at), log: m[3].replace(/\\t/g, "\t").replace(/\\f/g, "\f") });
  }
  const fences = text.split("\n").filter(l => l === "```http").length;
  if (out.length !== fences) throw Error(`${name}: ${fences} http blocks, ${out.length} read`);
  return out;
}

/** llhttp's log to messages. */
function messages(log, at) {
  const list = [];
  let m, error;
  for (const line of log.split("\n")) {
    let x;
    if (/ message begin$/.test(line)) list.push(m = { method: "", url: "", protocol: "", version: "", fields: [], body: "", head: false, done: false, last: "" });
    else if ((x = /span\[(\w+)\]=(cr|lf|null|".*")$/.exec(line))) {
      const [, name, raw] = x, value = raw === "cr" ? "\r" : raw === "lf" ? "\n" : raw === "null" ? "\0" : raw.slice(1, -1);
      if (name === "header_field") { if (!m.head) { if (m.last !== "field") m.fields.push(["", ""]); m.fields.at(-1)[0] += value; m.last = "field"; } }
      else if (name === "header_value") { if (!m.head) { m.fields.at(-1)[1] += value; m.last = "value"; } }
      else if (name === "body") m.body += value;
      else if (name in m) m[name] += value;
    } else if (/ header_(field|value) complete$/.test(line)) m.last = "";
    else if (/ headers complete /.test(line)) m.head = true;
    else if (/ message complete$/.test(line)) m.done = true;
    else if ((x = / error code=(\d+) reason="(.*)"$/.exec(line))) { error = { code: Number(x[1]), reason: x[2] }; break; }
    else if (!/ (method|url|protocol|version|chunk_extension_name|chunk_extension_value|chunk) complete$| chunk header len=\d+$| reset$| skip body$|^$/.test(line)) throw Error(`${at}: unknown log line ${line}`);
  }
  return { list, error };
}

function fieldsOf(m) {
  const by = new Map();
  for (const [name, value] of m.fields) {
    const key = name.toLowerCase(), v = value.replace(/^[ \t]+|[ \t]+$/g, "");
    by.set(key, by.has(key) ? by.get(key) + ", " + v : v);
  }
  return by;
}
const show = (method, target, by, body) => {
  const fields = [...by].sort((a, b) => a[0] < b[0] ? -1 : 1).map(([k, v]) => k + "=" + JSON.stringify(v.length > 64 ? v.slice(0, 64) + "..." : v));
  return `${method} ${target} {${fields.join(",")}} body=${body}`;
};

export function expected(log, at) {
  const { list, error } = messages(log, at);
  const calls = [], status = [];
  let end = "open", stopped = false;
  for (const m of list) {
    if (m.head && m.protocol !== "HTTP") { status.push("400"); end = "closed"; stopped = true; break; }
    // A bad Transfer-Encoding (15) is known from the head: refusing it before the handler runs is the right place.
    if (m.head && error?.code === 15 && !m.done && m.body === "") break;
    if (!m.head) break;
    const by = fieldsOf(m), url = new URL(m.url, "http://host");
    const failed = !m.done && error !== undefined;
    calls.push(show(m.method, url.pathname + url.search, by, failed ? "ERROR" : m.done ? JSON.stringify(m.body) : "?"));
    if (failed) { status.push("400"); end = "closed"; stopped = true; break; }
    if (!m.done) break;
    status.push("200");
    const tokens = (by.get("connection") ?? "").toLowerCase().split(",").map(s => s.trim());
    if (m.version === "1.0" ? !tokens.includes("keep-alive") : tokens.includes("close")) { end = "closed"; stopped = true; break; }
  }
  // Data after "Connection: close" (code 5) is simply not read. Every other error is answered 400 and closes.
  if (error && !stopped && error.code !== 5) { status.push("400"); end = "closed"; }
  return `${at} calls=[${calls.join(" ; ")}] status=${status.join(",")} end=${end}\n`;
}

/** One vector is one check: a `log` block of the source, or one case of ours. */
const vector = (id, bytes) => id + "\n" + Buffer.from(bytes, "latin1").toString("hex");
const input = (id, bytes, want) => ({ id, text: vector(id, bytes), expected: want + "checks 1\n", checks: 1 });
const line = (id, calls, status, end) => `${id} calls=[${calls.join(" ; ")}] status=${status} end=${end}\n`;

/** Cases of our own, expectations from RFC 9112 §6: smuggling shapes and our limits. */
function own() {
  const out = [];
  const add = (id, bytes, calls, status, end) => out.push(input("own/" + id, bytes, line("own/" + id, calls, status, end)));
  const head = (first, ...fields) => [first, "Host: a", ...fields, "", ""].join("\r\n");
  const second = head("GET /second HTTP/1.1");
  const post = (...f) => head("POST /a HTTP/1.1", ...f);
  // Both framings (RFC 9112 6.1): reading it as chunked is allowed if the connection then closes: never a second request.
  const chunked = ['POST /a {host="a",transfer-encoding="chunked"} body=""'];
  add("cl-then-te", post("Content-Length: 4", "Transfer-Encoding: chunked") + "0\r\n\r\n" + second, chunked, "200", "closed");
  add("te-then-cl", post("Transfer-Encoding: chunked", "Content-Length: 4") + "0\r\n\r\n" + second, chunked, "200", "closed");
  add("cl-differ", post("Content-Length: 4", "Content-Length: 5") + "abcde", [], "400", "closed");
  add("cl-list-differ", post("Content-Length: 4, 5") + "abcde", [], "400", "closed");
  add("cl-plus", post("Content-Length: +4") + "abcd", [], "400", "closed");
  add("cl-space-colon", post("Content-Length : 4") + "abcd", [], "400", "closed");
  add("te-not-last", post("Transfer-Encoding: chunked, identity") + "0\r\n\r\n" + second, [], "400", "closed");
  add("te-unknown", post("Transfer-Encoding: xchunked") + "0\r\n\r\n" + second, [], "400", "closed");
  add("te-http10", head("POST /a HTTP/1.0", "Connection: keep-alive", "Transfer-Encoding: chunked") + "0\r\n\r\n" + second, [], "400", "closed");
  add("chunk-size-overflow", post("Transfer-Encoding: chunked") + "10000000000000003\r\nabc\r\n0\r\n\r\n" + second,
    ['POST /a {host="a",transfer-encoding="chunked"} body=ERROR'], "400", "closed");
  // A handler that answers without reading: the body's bytes are never a request of their own.
  const inner = head("GET /smuggled HTTP/1.1");
  add("unread-cl", head("POST /ignore HTTP/1.1", `Content-Length: ${inner.length}`) + inner,
    [`POST /ignore {content-length="${inner.length}",host="a"} body=unread`], "200", "open");
  add("unread-chunked", head("POST /ignore HTTP/1.1", "Transfer-Encoding: chunked") + inner.length.toString(16) + "\r\n" + inner + "\r\n0\r\n\r\n",
    ['POST /ignore {host="a",transfer-encoding="chunked"} body=unread'], "200", "open");
  add("headers-101", head("GET /a HTTP/1.1", ...Array.from({ length: 100 }, (_, i) => `x-${i}: 1`)), [], "431", "closed");
  add("head-33k", head("GET /a HTTP/1.1", "x-long: " + "a".repeat(33 << 10)), [], "400", "closed");
  add("body-over-length", post("Content-Length: 65537") + "a".repeat(65537), [], "413", "closed");
  add("body-over-chunked", post("Transfer-Encoding: chunked") + "10001\r\n" + "a".repeat(65537) + "\r\n0\r\n\r\n",
    ['POST /a {host="a",transfer-encoding="chunked"} body=ERROR'], "400", "open");
  add("control", head("GET /a HTTP/1.1") + second,
    ['GET /a {host="a"} body=""', 'GET /second {host="a"} body=""'], "200,200", "open");
  return out;
}

let tally;
export const accounting = () => tally;

/** Sends a request no case expects: the program runs to its end and prints other calls. */
export const sabotage = (program, { id }) => ({ text: vector(id, "GET /sabotage HTTP/1.1\r\nHost: a\r\n\r\n") });

/** llhttp refuses bad input as it streams; a server may wait for the rest. A rejected case gets its empty line. */
function complete({ http, log }) {
  return / error code=/.test(log) && !http.endsWith("\r\n\r\n") ? http + "\r\n" : http;
}

export function convert(dir, { limit }) {
  const inputs = [], skipped = {};
  let total = 0;
  for (const [name, count] of Object.entries(FILES)) {
    const all = blocks(readFileSync(join(dir, "llhttp/test/request", name + ".md"), "utf8"), name);
    if (all.length !== count) throw Error(`${name}: ${all.length} cases, expected ${count}`);
    total += all.length;
    for (const c of all) {
      const why = c.meta.type !== "request" ? "lenient: we have no switch" : c.meta.skipBody ? "skipBody: a parser hook" : c.meta.pause ? "pause: a parser hook"
        : /Invalid method for HTTP|Expected space after method/.test(c.log) ? "llhttp knows a fixed list of methods; RFC 9110 allows any token" : "";
      if (why) skipped[why] = (skipped[why] ?? 0) + 1;
      else inputs.push(input(c.id, complete(c), expected(c.log, c.id)));
    }
  }
  tally = { source: total, converted: inputs.length, skipped };
  const mine = own();
  console.log(`llhttp: ${total} upstream, ${inputs.length} converted, skipped ${JSON.stringify(skipped)}, own ${mine.length}`);
  const all = [...inputs, ...mine];
  return [{ id: "server", files: { "main.ts": program }, inputs: all.slice(0, limit) }];
}

export function selfTest() {
  const got = blocks('## x\n\n<!-- meta={"type": "request"} -->\n```http\nPOST /a HTTP/1.1\nContent-Length: 1\\t\n\nz\n```\n\n```log\noff=0 message begin\noff=0 len=4 span[method]="POST"\noff=5 len=2 span[url]="/a"\noff=8 len=4 span[protocol]="HTTP"\noff=13 len=3 span[version]="1.1"\noff=19 len=14 span[header_field]="Content-Length"\noff=34 header_field complete\noff=35 len=2 span[header_value]="1\t"\noff=38 header_value complete\noff=40 headers complete method=3 v=1/1 flags=20 content_length=1\noff=40 len=1 span[body]="z"\noff=41 message complete\n```\n', "t");
  if (got[0].http !== "POST /a HTTP/1.1\r\nContent-Length: 1\t\r\n\r\nz") throw Error("llhttp wire bytes");
  if (expected(got[0].log, "t") !== 't calls=[POST /a {content-length="1"} body="z"] status=200 end=open\n') throw Error("llhttp expectation");
  if (expected('off=0 message begin\noff=3 error code=10 reason="Invalid header token"\n', "t") !== "t calls=[] status=400 end=closed\n") throw Error("llhttp rejection");
  let refused = false;
  try { expected("off=0 message begin\noff=1 something new\n", "t"); } catch { refused = true; }
  if (!refused) throw Error("an unknown log line was accepted");
}
