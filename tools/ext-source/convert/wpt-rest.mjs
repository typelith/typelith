// WPT compression, websockets and FileAPI: hand-typed ports in tests/ext/wpt-rest/, checked against the pinned upstream
// files. How many tests each upstream file has is counted here from that file's text (upstream code is never run), so a
// port that loses a test ends with another "checks <n>" line. The unit of accounting() is one testharness test.
//   node wpt-rest.mjs --serve     the loopback peer of the websockets program; prints its port
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { join, resolve } from "node:path";

const ports = resolve(import.meta.dirname, "../../../tests/ext/wpt-rest");

const count = (s, re) => s.match(re)?.length ?? 0;
/** The entry lines (indented by two) of each array literal that is the subject of a .forEach, in order of appearance. */
const arrays = s => [...s.matchAll(/^\[\n([\s\S]*?)\n\]\.forEach/gm)].map(m => count(m[1], /^ {2}\S/gm));
function range(s, re) {
  const m = re.exec(s);
  if (!m) throw Error(`loop bound not found: ${re}`);
  return Number(m[2]) - Number(m[1]);
}
const one = s => {
  const n = count(s, /(^|[^._\w])(async_test|promise_test|test)\(/g);
  if (n !== 1) throw Error(`expected one test, found ${n}`);
  return 1;
};

const TYPE = "a value or arity the types refuse";
const SHARED = "no shared WebAssembly memory";
const NOAPI = "an API Typelith does not offer";
const BROWSER = "browser only (origin, mixed content, private network, referrer, XHR)";
const PROTO = "patches a prototype or reflects on the global object";

// file -> [tests in the source, { reason: skipped of them }]. Files of a program are in the order its port runs them.
const compression = {
  "compression/compression-bad-chunks": (s, x) => { const n = count(s, /name: '/g); return [x.formats * n, { [TYPE]: x.formats * (n - 3), [SHARED]: x.formats * 2 }]; },
  "compression/compression-including-empty-chunk": (s, x) => [x.formats * count(s, /^ {2}\['/gm), {}],
  "compression/compression-large-flush-output": (s, x) => [x.formats, {}],
  "compression/compression-multiple-chunks": (s, x) => [x.formats * (range(s, /numberOfChunks = (\d+); numberOfChunks <= (\d+)/) + 1), {}],
  "compression/compression-output-length": (s, x) => [x.formats, {}],
  "compression/compression-stream": (s, x) => [1 + x.formats * count(s, /^ {2}\["/gm), { [TYPE]: 1 }],
  "compression/decompression-bad-chunks": (s, x) => { const n = count(s, /name: '/g); return [x.formats * n, { [TYPE]: x.formats * (n - 5), [SHARED]: x.formats * 2 }]; },
  "compression/decompression-brotli-large-window.tentative": s => [count(s, /promise_test\(/g), {}],
  "compression/decompression-buffersource": (s, x) => { const n = count(s, /name: '/g); return [x.samples * n, { [TYPE]: x.samples * (n - 2) }]; },
  "compression/decompression-correct-input": (s, x) => [x.samples, {}],
  "compression/decompression-corrupt-input": s => [3 * count(s, /format: '/g) + count(s, /^\s*result: '(success|error)'/gm) + 1, {}],
  "compression/decompression-empty-input": s => [count(s, /^ {2}\["/gm), {}],
  "compression/decompression-extra-input": (s, x) => [x.samples, {}],
  "compression/decompression-split-chunk": (s, x) => [x.samples * range(s, /chunkSize = (\d+); chunkSize < (\d+)/), {}],
  "compression/decompression-uint8array-output": (s, x) => [x.samples, {}],
};

const singles = [
  "Close-1000-reason", "Close-1000-verify-code", "Close-1000", "Close-1005-verify-code", "Close-1005", "Close-2999-reason",
  "Close-3000-reason", "Close-3000-verify-code", "Close-4999-reason", "Close-Reason-124Bytes", "Close-delayed",
  "Close-readyState-Closed", "Close-readyState-Closing", "Close-reason-unpaired-surrogates", "Close-server-initiated-close",
  "Close-undefined", "Create-asciiSep-protocol-string", "Create-http-urls", null, "Create-nonAscii-protocol-string",
  "Create-protocol-with-space", "Create-protocols-repeated-case-insensitive", "Create-protocols-repeated",
  "Create-url-with-space", "Create-valid-url-array-protocols", "Create-valid-url-binaryType-blob",
  "Create-valid-url-protocol-empty", "Create-valid-url-protocol-setCorrectly", "Create-valid-url-protocol-string",
  "Create-valid-url-protocol", "Create-valid-url", "Send-0byte-data", "Send-65K-data", "Send-before-open",
  "Send-binary-65K-arraybuffer", "Send-binary-arraybuffer", "Send-binary-arraybufferview-uint8-offset-length",
  "Send-binary-arraybufferview-uint8-offset", "Send-binary-blob", "Send-data", "Send-paired-surrogates",
  "Send-unicode-data", "Send-unpaired-surrogates",
];
const websockets = {};
for (const name of singles) {
  if (name === null) websockets["websockets/Create-invalid-urls"] = s => [arrays(s)[0], {}];
  else websockets["websockets/" + name] = s => [one(s), {}];
}
websockets["websockets/close-invalid"] = s => [arrays(s)[0], { [TYPE]: 2 }];
websockets["websockets/interfaces/WebSocket/close/close-connecting-async"] = s => [one(s), {}];
websockets["websockets/send-many-64K-messages-with-backpressure"] = s => [one(s), {}];

const endings = s => { const [good, bad] = arrays(s); return [good + bad + count(s, /^test\(/gm), { [TYPE]: bad }]; };
const calls = /^\s*(test|test_blob|test_blob_binary)\(/gm;
const fileapi = {
  "FileAPI/blob/Blob-array-buffer": s => [count(s, /promise_test\(/g), {}],
  "FileAPI/blob/Blob-bytes": s => [count(s, /promise_test\(/g), {}],
  "FileAPI/blob/Blob-constructor-endings": endings,
  "FileAPI/blob/Blob-constructor": s => {
    const [bags, invalid] = arrays(s), types = count(s, /^ {2}\[\[/gm);
    // Four call sites are inside loops; one test is an async_test.
    const total = count(s, calls) - 4 + count(s, /= async_test\(/g) + 2 * bags + invalid + types;
    // Ported: 12 single tests, the two option bags the types accept, the type table.
    const ported = 12 + 2 * 2 + types;
    // Not offered: MessagePort, Float16Array, BigInt64Array.
    const proto = 8, absent = 3, refused = total - ported - proto - absent;
    return [total, { [TYPE]: refused, [PROTO]: proto, [NOAPI]: absent }];
  },
  "FileAPI/blob/Blob-newobject": s => [count(/^\[(.*)\]\.forEach/m.exec(s)[1], /'/g) / 2, {}],
  "FileAPI/blob/Blob-slice-overflow": s => [count(s, /^test\(/gm), {}],
  "FileAPI/blob/Blob-slice": s => {
    const [invalid, valid] = [/var invalidTypes = \[\n([\s\S]*?)\n\];/, /var validTypes = \[\n([\s\S]*?)\n\];/].map(re => count(re.exec(s)[1], /^ {2}"/gm));
    return [count(s, /^test_blob\(/gm) + 1 + count(s, /^ {2}test_blob\(/gm) - 2 + 2 * count(s, /\{start:/g) + invalid + valid, { [TYPE]: 1 }];
  },
  "FileAPI/blob/Blob-stream": s => [count(s, /promise_test\(/g), {}],
  "FileAPI/blob/Blob-text": s => [count(s, /promise_test\(/g), {}],
  "FileAPI/file/File-constructor-endings": endings,
  "FileAPI/file/File-constructor": s => {
    const [bits, types, badBags, bags] = arrays(s);
    const total = count(s, /^test\(/gm) + count(s, /^test_first_argument\(/gm) + count(s, /^test_second_argument\(/gm) + bits + types + badBags + bags;
    return [total, { [TYPE]: 23, [PROTO]: 1 }];
  },
  ...Object.fromEntries(["controls", "punctuation", "utf-8", null].map(k => "FileAPI/file/send-file-formdata" + (k ? "-" + k : ""))
    .map(name => [name, s => [count(s, /^\s*formDataPostFileUploadTest\(\{/gm), {}]])),
};

// Whole files that are not ported.
const left = {
  "compression/compression-constructor-error": [TYPE, s => count(s, /^test\(/gm)],
  "compression/decompression-constructor-error": [TYPE, s => count(s, /^test\(/gm)],
  "compression/compression-with-detach": [PROTO, one],
  "compression/decompression-with-detach": [PROTO, one],
  "compression/idlharness.https": [NOAPI, () => 1],
  "websockets/idlharness": [NOAPI, () => 1],
  "websockets/Close-onlyReason": [TYPE, one],
  "websockets/Create-blocked-port": ["needs a server behind every blocked port", s => 1 + count(s, /^\s*\d+,/gm)],
  "websockets/Create-extensions-empty": [NOAPI, one],
  "websockets/Create-non-absolute-url": ["no base URL outside a document", s => arrays(s)[0]],
  "websockets/Create-on-worker-shutdown": [NOAPI, one],
  "websockets/Send-null": [TYPE, one],
  ...Object.fromEntries(["float16", "float32", "float64", "int16-offset", "int32", "int8", "uint16-offset-length", "uint32-offset"]
    .map(k => ["websockets/Send-binary-arraybufferview-" + k, [TYPE, one]])),
  "websockets/basic-auth": [BROWSER, one],
  "websockets/binaryType-wrong-value": [TYPE, one],
  "websockets/bufferedAmount-unchanged-by-sync-xhr": [BROWSER, one],
  "websockets/constructor": [TYPE, one],
  "websockets/constructor/option-bag": [TYPE, s => count(s, /async_test\(/g)],
  "websockets/constructor/target-address-space": [BROWSER, s => count(s, /^(async_)?test\(/gm)],
  "websockets/constructor/third-param-ignored": [TYPE, s => count(s, /promise_test\(/g)],
  "websockets/eventhandlers": [TYPE, s => count(/^\[(.*)\]\.forEach/m.exec(s)[1], /"/g) / 2],
  "websockets/mixed-content.https": [BROWSER, one],
  "websockets/referrer": [BROWSER, one],
  "FileAPI/blob/Blob-textStream": [NOAPI, s => count(s, /^(promise_)?test\(/gm)],
  "FileAPI/blob/Blob-constructor-detached-buffer": [NOAPI, s => count(s, /^test_blob\(/gm)],
};

// One checked value of each port made wrong, for --sabotage.
const breaks = {
  compression: ['encode("HelloHello")', 'encode("HelloHellO")'],
  websockets: ["assert_equals(e.code, 3000,", "assert_equals(e.code, 3001,"],
  fileapi: ["blob.size).size, 1,", "blob.size).size, 2,"],
};
const groups = { compression, websockets, fileapi };

let tally;
export const accounting = () => tally;

let peer;
async function startPeer() {
  const child = spawn(process.execPath, [import.meta.filename, "--serve"], { stdio: ["ignore", "pipe", "inherit"] });
  process.on("exit", () => child.kill());
  const [chunk] = await once(child.stdout, "data");
  child.stdout.destroy();
  child.unref();
  const port = Number(String(chunk).trim());
  if (!port) throw Error("the websocket peer did not start");
  return "ws://127.0.0.1:" + port;
}

export async function convert(dir) {
  const source = JSON.parse(readFileSync(join(ports, "source.json"), "utf8"));
  const upstream = new Set(source.files.map(f => f.name).filter(n => n.endsWith(".any.js")).map(n => n.slice(0, -7)));
  const text = name => readFileSync(join(dir, name + ".any.js"), "utf8");
  const shared = {
    formats: count(readFileSync(join(dir, "compression/resources/formats.js"), "utf8"), /^ {2}"/gm),
    samples: count(readFileSync(join(dir, "compression/resources/decompression-input.js"), "utf8"), /^ {2}\["[a-z-]+", \w+ChunkValue\]/gm),
  };
  let total = 0, converted = 0;
  const skipped = {};
  const skip = (reason, n) => { if (n) skipped[reason] = (skipped[reason] ?? 0) + n; };
  const seen = new Set();
  const take = name => {
    if (!upstream.has(name) || seen.has(name)) throw Error(`${name}: not an upstream file, or listed twice`);
    seen.add(name);
    return text(name);
  };
  const harness = readFileSync(join(ports, "harness.ts"), "utf8");
  const programs = [];
  for (const [id, files] of Object.entries(groups)) {
    const port = readFileSync(join(ports, id + ".ts"), "utf8");
    let lines = "", checks = 0;
    for (const [name, counted] of Object.entries(files)) {
      const [n, skips] = counted(take(name), shared);
      const short = name.replace(/\.tentative$/, "");
      if (!port.includes(`file("${short}");`)) throw Error(`${id}.ts has no section for ${name}`);
      let kept = n;
      for (const [reason, k] of Object.entries(skips)) { skip(reason, k); kept -= k; }
      if (!(kept > 0)) throw Error(`${name}: ${n} tests, ${kept} ported`);
      for (let k = 1; k <= kept; k++) lines += `ok ${short} #${k}\n`;
      total += n;
      checks += kept;
    }
    converted += checks;
    const expected = lines + `checks ${checks}\n`;
    const program = { id, files: { "main.ts": port, "harness.ts": harness } };
    if (id !== "websockets") programs.push({ ...program, expected, checks });
    else programs.push({ ...program, inputs: [{ id: "loopback", text: peer ??= await startPeer(), expected, checks }] });
  }
  for (const [name, [reason, counted]] of Object.entries(left)) {
    const n = counted(take(name));
    total += n;
    skip(reason, n);
  }
  const unlisted = [...upstream].filter(n => !seen.has(n));
  if (unlisted.length) throw Error(`upstream files with no decision: ${unlisted.join(" ")}`);
  tally = { source: total, converted, skipped };
  return programs;
}

export function sabotage(program) {
  const [from, to] = breaks[program.id];
  const port = program.files["main.ts"];
  if (port.split(from).length !== 2) throw Error(`${program.id}: ${from} does not occur exactly once`);
  return { files: { "main.ts": port.replace(from, to) } };
}

export function selfTest() {
  if (arrays("[\n  1,\n  2,\n].forEach(f);\n[\n  {a},\n].forEach(g)").join() !== "2,1") throw Error("array count");
  let refused = false;
  try { one("test(a); test(b);"); } catch { refused = true; }
  if (!refused || one('var test = async_test("x"); test.step_func(f)') !== 1) throw Error("test count");
  for (const [id, [from]] of Object.entries(breaks)) {
    if (readFileSync(join(ports, id + ".ts"), "utf8").split(from).length !== 2) throw Error(`${id}: the sabotage point moved`);
  }
}

/* The loopback peer: the pywebsocket handlers of websockets/handlers that the ports use, in Node. */
function frame(opcode, body) {
  const head = body.length < 126 ? Buffer.from([0x80 | opcode, body.length]) : body.length < 65536 ? Buffer.alloc(4) : Buffer.alloc(10);
  if (body.length >= 126) {
    head[0] = 0x80 | opcode;
    if (body.length < 65536) { head[1] = 126; head.writeUInt16BE(body.length, 2); }
    else { head[1] = 127; head.writeBigUInt64BE(BigInt(body.length), 2); }
  }
  return Buffer.concat([head, body]);
}

function session(path, protocol, socket, head) {
  let pending = head, kind = 0, parts = [], queue = Promise.resolve();
  const message = async (opcode, body) => {
    if (path === "/receive-many-with-backpressure") {
      socket.pause();
      await new Promise(done => setTimeout(done, 100));
      socket.write(frame(1, Buffer.from(String(body.length))));
      socket.resume();
    } else if (path === "/echo") {
      socket.write(frame(opcode, body));
      if (opcode === 1 && body.toString() === "Goodbye") socket.write(frame(8, Buffer.from([3, 232])));
    }
  };
  const read = chunk => {
    pending = Buffer.concat([pending, chunk]);
    while (pending.length >= 2) {
      const opcode = pending[0] & 15, last = pending[0] & 128, n = pending[1] & 127;
      const at = n === 127 ? 10 : n === 126 ? 4 : 2;
      if (pending.length < at + 4) return;
      const length = n === 127 ? Number(pending.readBigUInt64BE(2)) : n === 126 ? pending.readUInt16BE(2) : n;
      if (pending.length < at + 4 + length) return;
      const mask = pending.subarray(at, at + 4), body = Buffer.from(pending.subarray(at + 4, at + 4 + length));
      for (let i = 0; i < length; i++) body[i] ^= mask[i % 4];
      pending = pending.subarray(at + 4 + length);
      if (opcode === 8) {
        const wait = path === "/delayed-passive-close" ? 1000 : 0;
        queue = queue.then(() => new Promise(done => setTimeout(done, wait))).then(() => socket.end(frame(8, body)));
      } else if (opcode === 9) socket.write(frame(10, body));
      else if (opcode < 3) {
        if (opcode) kind = opcode;
        parts.push(body);
        if (last) {
          const whole = Buffer.concat(parts), was = kind;
          parts = [];
          queue = queue.then(() => message(was, whole));
        }
      }
    }
  };
  if (path === "/protocol_array") socket.write(frame(1, Buffer.from(protocol)));
  socket.on("data", read);
  read(Buffer.alloc(0));
}

async function serve() {
  const server = createServer((req, res) => res.writeHead(404).end());
  server.on("upgrade", (request, socket, head) => {
    socket.on("error", () => socket.destroy());
    const path = request.url;
    const asked = (request.headers["sec-websocket-protocol"] ?? "").split(",").map(s => s.trim()).filter(Boolean);
    const protocol = path === "/protocol_array" ? asked[0] : asked.includes("echo") ? "echo" : undefined;
    const accept = createHash("sha1").update(request.headers["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
    setTimeout(() => {
      if (socket.destroyed) return;
      socket.write("HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Accept: " + accept +
        (protocol ? "\r\nSec-WebSocket-Protocol: " + protocol : "") + "\r\n\r\n");
      session(path, protocol ?? "", socket, head);
    }, path === "/handshake_sleep_2" ? 2000 : 0);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  console.log(server.address().port);
}
if (process.argv[1] === import.meta.filename && process.argv[2] === "--serve") await serve();
