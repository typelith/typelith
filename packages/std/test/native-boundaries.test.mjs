import assert from "node:assert/strict";
import { execFile, execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempDisposableSync, readdirSync, readFileSync, truncateSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, posix } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import * as ts from "../../../tools/lib/typescript.mjs";
import { caseBinary } from "../../compiler/test/support/case-binary.mjs";
import { nativeLith } from "../../../tools/lib/native-lith.mjs";

// Exercise std at the system boundary without requiring a native provider to fail on demand.
// `imports` holds what the module sees, by its path in src.
function load(name, imports) {
  const source = readFileSync(new URL("../src/" + name + ".ts", import.meta.url), "utf8");
  const { outputText } = ts.transpile(source, { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS });
  const result = {};
  // The base class of platform objects has no part in the system.
  const base = name === "values/platform" ? {} : { "values/platform.js": load("values/platform", {}) };
  const seen = spec => spec.startsWith(".") ? posix.join(posix.dirname(name), spec) : spec;
  Function("exports", "require", outputText)(result, spec => spec === "lith:internal:core" ? { internal() {}, nonEnumerable() {}, ...imports[spec] } : imports[seen(spec)] ?? base[seen(spec)] ?? {});
  return result;
}

// The halves of lith:path: the one that asks the system, over the pure one.
const pathHost = system => load("lith/path-host", { "lith:internal:system": system, "lith/path-pure.js": load("lith/path-pure", {}) });

test("storage ignores only ENOENT, independent of diagnostic language", async () => {
  const error = Object.assign(new Error("ENOENT: misleading"), { code: "EACCES" });
  const storage = load("lith/storage", {
    "values/errors.js": { Error },
    "web/storage.js": { __storageParse: () => ({}), __storageAttach() {} },
    "lith/fs.js": { readFile: async () => { throw error; } },
    "lith/path.js": { resolve: path => path },
  });
  await assert.rejects(storage.persistLocalStorage("hidden"), e => e === error);
  error.code = "ENOENT";
  error.message = "absent";
  await storage.persistLocalStorage("missing");
});

test("Headers drops cached pairs at deletion, before another sorted read", () => {
  const { Headers } = load("web/headers", { "values/core.js": { __rt_toString: String } });
  const headers = new Headers();
  headers.set("x", "a".repeat(65536));
  headers.forEach(() => {});
  const pairs = headers.__sorted();
  assert.equal(pairs.length, 1);
  headers.delete("x");
  assert.equal(pairs.length, 0);
});

test("join registers the enclosing array once across object conversions", () => {
  const rows = Array.from({ length: 1000 }, () => [""]);
  let registrations = 0;
  const arr = {
    len: a => a.length, get: (a, i) => a[i], alloc: n => Array(n),
    set: (a, i, x) => { a[i] = x; }, setLen: (a, n) => { a.length = n; },
    push(a, value) { if (value === rows) registrations++; a.push(value); },
  };
  const is = {
    array: Array.isArray, string: x => typeof x === "string", number: x => typeof x === "number",
    boolean: x => typeof x === "boolean", bigint: x => typeof x === "bigint", null: x => x === null, undefined: x => x === undefined,
  };
  const { __arrayJoin } = load("values/core", {
    "lith:internal:core": { arr, is, str: { len: s => s.length, isAscii: () => true } },
    "lith:internal:runtime": { objectGetProperty: (o, k) => o[k] },
  });
  assert.equal(__arrayJoin(rows, ""), "");
  assert.equal(registrations, 1);
});

test("serve passes the host default sentinel unless maxBody is explicit", async () => {
  const limits = [];
  const { __serve } = load("web/fetch", {
    "lith:internal:system": { Http: { listen(...args) { limits.push(args[3]); throw new Error("stop"); } } },
    "values/errors.js": { TypeError },
    "values/core.js": { __isPrimitive: () => false },
    "streams/readable.js": { __Source: class {} },
    "streams/stream-util.js": { __ReadRequest: class {}, __sRejected: e => Promise.reject(e) },
    "web/fetch-server.js": { Server: class {} },
  });
  for (const maxBody of [undefined, 42, 2 ** 32 + 1, Number.MAX_SAFE_INTEGER]) {
    await assert.rejects(__serve({ port: 0, maxBody }, () => {}), /stop/);
  }
  for (const maxBody of [-1, 0.5, NaN, Infinity, 2 ** 53]) {
    await assert.rejects(__serve({ port: 0, maxBody }, () => {}), /invalid limits/);
  }
  for (const maxConnections of [-1, 1.5, 4097, 2 ** 32]) {
    await assert.rejects(__serve({ port: 0, maxConnections }, () => {}), /invalid limits/);
  }
  await assert.rejects(__serve({ port: 0, tls: {} }, () => {}), /PEM certificate and key/);
  assert.deepEqual(limits, [0, 42, 2 ** 32 + 1, Number.MAX_SAFE_INTEGER]);
});

test("file: URLs given to the file APIs have the form of this system", () => {
  const seen = [];
  const at = platform => load("url/file-url", {
    "lith:internal:system": { Os: { platform: () => platform } },
    "lith/path.js": { fileURLToPath: (url, options) => { seen.push(options.windows); return "path of " + url; } },
  });
  const fs = platform => load("lith/fs", { "url/file-url.js": at(platform), "lith:internal:system": { Fs: { readBytesSync: path => path } } });
  assert.equal(fs("windows").readFileSync(new URL("file:///C:/a")), "path of file:///C:/a");
  assert.equal(fs("linux").readFileSync(new URL("file:///a")), "path of file:///a");
  assert.equal(fs("windows").readFileSync("C:\\a"), "C:\\a");
  assert.deepEqual(seen, [true, false]);
});

test("a Windows file URL exposes only the last path component as File.name", () => {
  const system = { Os: { platform: () => "windows" } };
  const imports = { "lith:internal:system": system, "lith/path.js": { ...load("lith/path-pure", {}), ...pathHost({}), fileURLToPath } };
  const { file } = load("fs/file", {
    ...imports, "url/file-url.js": load("url/file-url", imports), "binary/blob.js": { Blob: { __attachFile() {} } },
  });
  assert.equal(file(new URL("file:///C:/private/photo.jpg")).name, "photo.jpg");
});

test("a Blob with native endings has those of the system", async () => {
  for (const [platform, expected] of [["windows", "a\r\nb\r\nc\r\n"], ["linux", "a\nb\nc\n"]]) {
    const { Blob } = load("binary/blob", {
      "lith:internal:system": { Os: { platform: () => platform } },
      "binary/buffer.js": { __bytesOfBufferSource: () => null, __utf8Encode: text => new TextEncoder().encode(text) },
      "values/core.js": { __rt_toString: String },
      "text/text-encoding.js": { __utf8Decode: bytes => new TextDecoder().decode(bytes) },
      "values/util.js": load("values/util", { "numbers/numconv.js": { __toIntegerOrInfinity: x => Math.trunc(x) || 0 } }),
    });
    assert.equal(await new Blob(["a\r\nb\rc\n"], { endings: "native" }).text(), expected);
    assert.equal(await new Blob(["a\r\nb\rc\n"]).text(), "a\r\nb\rc\n");
  }
});

test("a composite Blob observes a repeated disk source once per plan", () => {
  const { Blob } = load("binary/blob", {
    "values/util.js": load("values/util", { "numbers/numconv.js": { __toIntegerOrInfinity: x => Math.trunc(x) || 0 } }),
  });
  let stats = 0;
  const disk = new Blob();
  Blob.__attachFile(disk, { get size() { return ++stats; } });
  const pair = new Blob([disk, new Blob([disk])]);
  assert.equal(pair.size, 2);
  assert.equal(pair.size, 4);
  assert.equal(stats, 2);
});

test("win32.resolve starts at the directory of the drive, or at its root", () => {
  const { win32 } = pathHost({ Process: { currentDirectory: () => "C:\\work", environment: () => ["PATH=x", "=D:=D:\\there", "=E:=F:\\other"] } });
  for (const [paths, expected] of [
    [["tmp"], "C:\\work\\tmp"], [["c:tmp"], "c:\\work\\tmp"], [["d:tmp"], "d:\\there\\tmp"], [["G:tmp"], "G:\\tmp"], [["G:"], "G:\\"],
    [["E:tmp"], "E:\\tmp"], [["C:\\a", "G:b", "..\\c"], "G:\\c"], [["G:\\a", "G:b"], "G:\\a\\b"], [["G:a", "\\r"], "G:\\r"],
  ]) assert.equal(win32.resolve(...paths), expected, paths.join());
  assert.equal(win32.relative("C:\\work\\a", "G:b"), "G:\\b");
});

test("native errors retain their class and code", () => {
  const classes = load("values/errors", { "lith:internal:core": { str: { equals: (a, b) => a === b } }, "lith:internal:runtime": { errorFrames: () => undefined }, "lith:reflect": { reflect() {} } });
  const make = classes.Error.fromNative;
  const range = make("bad", "RangeError", "ERR_OUT_OF_RANGE");
  assert.ok(range instanceof classes.RangeError);
  assert.equal(range.code, "ERR_OUT_OF_RANGE");
  const type = make("bad", "TypeError", "ERR_INVALID_ARG_TYPE");
  assert.ok(type instanceof classes.TypeError);
  assert.equal(type.code, "ERR_INVALID_ARG_TYPE");
  const abort = make("cancel", "AbortError");
  assert.ok(abort instanceof classes.DOMException);
  assert.equal(abort.name, "AbortError");
  assert.equal(abort.code, 20);
});

test("EventSource requests a zero-delay task for each queued event", async () => {
  const pending = [], delays = [];
  const timers = load("async/timers", {
    "lith:internal:runtime": { timerStart(run, delay) { pending.push(run); delays.push(delay); return pending.length; } },
    "collections/collections.js": { Map },
    "async/promise.js": { __ac_current() {}, __ac_enter() {}, __ac_leave() {} },
  });
  const body = new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode("data: a\n\ndata: b\n\n")); } });
  const { EventSource } = load("web/eventsource", {
    "lith:internal:core": { str: { len: s => s.length, code: (s, i) => s.charCodeAt(i) } },
    "async/events.js": { Event, EventTarget },
    "web/websocket.js": { MessageEvent },
    "streams/abort.js": { AbortController },
    "text/text-encoding.js": {
      __Utf8StreamDecoder: class {
        #decoder = new TextDecoder();
        chunk(input, stream) { return this.#decoder.decode(input, { stream }); }
      },
    },
    "binary/buffer.js": {
      __utf8Encode: s => new TextEncoder().encode(s),
      __decodeView: bytes => ({ bytes, size: bytes.length }),
      __byteAt: (view, i) => view.bytes[i],
    },
    "url/url.js": { URL },
    "web/headers.js": { Headers },
    "async/timers.js": timers,
    "web/fetch.js": { fetch: async () => Object.assign(new Response(body, { headers: { "content-type": "text/event-stream" } }), { __watch: null }) },
    "streams/queue.js": load("streams/queue", {}),
    "lith/framing.js": load("lith/framing", {}),
  });
  const source = new EventSource("http://localhost/");
  const seen = [];
  source.onmessage = e => { seen.push(e.data); queueMicrotask(() => seen.push("microtask")); };
  await new Promise(resolve => setImmediate(resolve));
  while (pending.length) { pending.shift()(); await Promise.resolve(); }
  source.close();
  assert.deepEqual(delays, [0, 0]);
  assert.deepEqual(seen, ["a", "microtask", "b", "microtask"]);
});

async function fetchClient(handler, body) {
  using dir = mkdtempDisposableSync(join(tmpdir(), "std-fetch-"));
  const file = join(dir.path, "main.ts");
  const server = createServer(handler);
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  try {
    writeFileSync(file, `
      import { exit } from "lith:process";
      async function run(): Promise<void> {
        const url = "http://127.0.0.1:${server.address().port}/";
        const controller = new AbortController();
        ${body}
      }
      const timer = setTimeout(() => exit(1), 10000);
      run().then(() => clearTimeout(timer));
    `);
    const { stdout } = await promisify(execFile)(nativeLith(), ["run", file], { cwd: dir.path, timeout: 180000 });
    return stdout.trim();
  } finally {
    server.close();
    server.closeAllConnections();
  }
}

test("aborting a cloned response rejects both pending reads with the caller's reason", async () => {
  let streaming;
  const output = await fetchClient((req, res) => {
    if (req.url === "/release") {
      streaming.end("late");
      res.end();
    } else {
      streaming = res;
      res.flushHeaders();
    }
  }, `
    const response = await fetch(url, { signal: controller.signal });
    const copy = response.clone();
    const reason = new Error("stop");
    const read = async (r: Response): Promise<boolean> => {
      try { await r.body!.getReader().read(); return false; }
      catch (error) { return error === reason; }
    };
    const first = read(response);
    const second = read(copy);
    controller.abort(reason);
    await fetch(url + "release");
    console.log(await first, await second);
  `);
  assert.equal(output, "true true");
});

// Both give the upload up with the connection. Node cancels the source only when it next produces; fetch gives it back
// at once.
test("an early HTTP response cancels and unlocks an idle upload", async () => {
  const output = await fetchClient((req, res) => {
    req.once("data", () => {
      res.writeHead(200, { "Content-Length": "0", Connection: "close" });
      res.end();
    });
  }, `
    let cancelled = 0;
    const body = new ReadableStream<Uint8Array>({
      start(c) { c.enqueue(new Uint8Array([42])); },
      cancel() { cancelled++; }
    });
    const response = await fetch(url, { method: "POST", body, duplex: "half", signal: controller.signal });
    controller.abort();
    for (let i = 0; i < 200 && body.locked; i++) await new Promise<void>(done => setTimeout(done, 10));
    console.log(response.status, cancelled, body.locked);
  `);
  assert.equal(output, "200 1 false");
});

test("long abort deadlines, fetch signal cleanup and directory upload errors", () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "std-boundaries-"));
  const file = join(dir.path, "main.ts");
  writeFileSync(file, `
    import { exit } from "lith:process";
    import { file } from "lith:fs";
    const source = new AbortController();
    async function upload(): Promise<WeakRef<object>> {
      const body = file(".");
      try {
        await fetch("http://localhost/", { signal: source.signal, body, method: "POST" });
      } catch (e) { console.log((e as { code: string }).code); }
      return new WeakRef<object>(body);
    }
    async function run(): Promise<void> {
      const long = AbortSignal.timeout(4294967295);
      const body = await upload();
      // The signal lives on; what it holds of the failed request would keep the body alive.
      setTimeout(() => { console.log(body.deref() === undefined, source.signal.aborted, long.aborted); exit(0); }, 25);
    }
    run();
  `);
  const output = execFileSync(nativeLith(), ["run", file], { cwd: dir.path, encoding: "utf8", timeout: 180000 });
  assert.equal(output.trim(), "EISDIR\ntrue false false");
});

// The objects of std's Web classes, as a program makes them: none has an own enumerable property, as in Node.
const platformObjects = [
  `new Headers({ authorization: "secret-token" })`,
  `new Request("http://a/", { headers: { authorization: "secret-token" } })`,
  `new Response("x", { headers: { authorization: "secret-token" } })`,
  `new URL("http://a/?b=1")`,
  `new URLSearchParams("a=1")`,
  `new Blob(["x"])`,
  `new File(["x"], "f")`,
  `new AbortController()`,
  `AbortSignal.abort()`,
  `new ReadableStream()`,
  `new ReadableStream().getReader()`,
  `new WritableStream()`,
  `new WritableStream().getWriter()`,
  `new TransformStream()`,
  `new ByteLengthQueuingStrategy({ highWaterMark: 1 })`,
  `new CountQueuingStrategy({ highWaterMark: 1 })`,
  `new TextEncoderStream()`,
  `new TextDecoderStream()`,
  `[1].values()`,
  `(function* () {})()`,
  `(async function* () {})()`,
];
const platformProbe = `
  const all: unknown[] = [${platformObjects.join(", ")}];
  for (const o of all) {
    // for-in in Node also walks the prototype's accessors, which we do not have: count the own keys it gives
    let own = 0;
    for (const key in o as object) if (Object.hasOwn(o as object, key)) own++;
    console.log(JSON.stringify(o), Object.keys(o as object).length, Object.keys({ ...(o as object) }).length, own);
  }`;

const diskSize = 128 << 20;
const files = caseBinary({
  sendBudget: `
    import { serve, upgradeWebSocket } from "lith:http";
    export async function run(): Promise<void> {
      const server = await serve({ port: 0 }, (request: Request) => {
        const limit = new URL(request.url).pathname === "/small" ? 1000 : 0;
        const { socket, response } = upgradeWebSocket(request, { maxMessageSize: limit });
        socket.onmessage = event => socket.send(new Uint8Array((event.data as ArrayBuffer).byteLength * 2));
        socket.binaryType = "arraybuffer";
        return response;
      });
      async function exchange(path: string, size: number): Promise<void> {
        const socket = new WebSocket("ws://127.0.0.1:" + server.port + path);
        socket.binaryType = "arraybuffer";
        const closed = Promise.withResolvers<void>();
        socket.onopen = () => socket.send(new Uint8Array(size));
        socket.onmessage = event => { console.log("got", (event.data as ArrayBuffer).byteLength); socket.close(1000); };
        socket.onclose = event => { console.log(event.code, event.reason); closed.resolve(); };
        await closed.promise;
      }
      await exchange("/", 2000000);
      await exchange("/small", 501);
      await exchange("/small", 1001);
      await server.close();
    }
  `,
  stdinCancel: `
    import { stdin } from "lith:process";
    export async function run(): Promise<void> {
      const first = stdin().getReader();
      const abandoned = first.read();
      await new Promise<void>(done => setTimeout(done, 200));
      await first.cancel();
      await abandoned;
      console.log("cancelled");
      const chunk = await stdin().getReader().read();
      console.log("got", chunk.value === undefined ? "nothing" : new TextDecoder().decode(chunk.value).trim());
    }
  `,
  limits: `
    import { gzipSync, gunzipSync, gunzip, deflateSync, inflateSync, deflateRawSync, inflateRawSync, brotliCompressSync, brotliDecompressSync, zstdCompressSync, zstdDecompressSync } from "lith:compress";
    import { writeFileSync, file } from "lith:fs";
    import { serve, fileResponse } from "lith:http";
    function failure(run: () => Uint8Array): string {
      try { return "ok " + run().length; }
      catch (e) { return (e instanceof RangeError ? "RangeError " : "other ") + (e as { code?: string }).code; }
    }
    export async function run(): Promise<void> {
      const data = new Uint8Array(100000);
      const limit = { maxOutputLength: 99999 };
      console.log(failure(() => gunzipSync(gzipSync(data), limit)), failure(() => gunzipSync(gzipSync(data), { maxOutputLength: 100000 })));
      console.log(failure(() => inflateSync(deflateSync(data), limit)), failure(() => inflateRawSync(deflateRawSync(data), limit)));
      console.log(failure(() => brotliDecompressSync(brotliCompressSync(data, 1), limit)), failure(() => zstdDecompressSync(zstdCompressSync(data), limit)));
      console.log(failure(() => gunzipSync(gzipSync(data), { maxOutputLength: 0 })));
      try { await gunzip(gzipSync(data), limit); console.log("async ok"); }
      catch (e) { console.log("async", e instanceof RangeError, (e as { code?: string }).code); }
      for (const max of [99999, 100000]) {
        const out = new Blob([gzipSync(data)]).stream().pipeThrough(new DecompressionStream("gzip", { maxOutputLength: max }));
        try { console.log("stream", (await new Response(out).arrayBuffer()).byteLength); }
        catch (e) { console.log("stream", e instanceof RangeError, (e as { code?: string }).code); }
      }
      writeFileSync("page", "hello");
      const page = file("page");
      const server = await serve({ port: 0 }, (request: Request) => fileResponse(request, page));
      try {
        const head = await fetch("http://127.0.0.1:" + server.port, { method: "HEAD" });
        console.log("head", head.status, head.headers.get("content-length"));
      } finally { await server.close(); }
    }
  `,
  intervals: `
    import { fileFrom } from "lith:fs";
    import { serve } from "lith:http";
    export async function run(): Promise<void> {
      let calls = 0;
      const source = fileFrom({
        name: "photo", type: "IMAGE/PNG", lastModified: 123, size: 4294967306,
        async read(at: number, n: number) {
          calls++;
          console.log(at, n);
          if (n > 65536) throw new Error("unbounded");
          return new Uint8Array(n).fill(65);
        }
      });
      const part = structuredClone(source).slice(-10).slice(2, 5);
      console.log(source.name, source.type, source.lastModified, part.size, calls);
      console.log(await part.text());
      let total = 0;
      for await (const bytes of source.slice(1, 65539).stream()) total += bytes.length;
      console.log(total);
      const server = await serve({ port: 0 }, (req: Request) => new Response(req.body));
      try {
        const r = await fetch("http://127.0.0.1:" + server.port, { method: "POST", body: part });
        console.log(await r.text());
      } finally { await server.close(); }
      const shared = new Uint8Array([0, 65, 66, 0]);
      const view = fileFrom({ name: "view", size: 2, lastModified: 0, async read() { return shared.subarray(1, 3); } });
      console.log((await view.arrayBuffer()).byteLength, await new Response(view).text(), shared.byteLength);
      for (const n of [1, 5, -1]) {
        const f = fileFrom({ name: "short", size: 4, lastModified: 0, async read(at: number, length: number) {
          console.log("read", n, at, length);
          if (n < 0) throw new Error("provider failed");
          return new Uint8Array(n).fill(65 + at);
        } });
        try { console.log((await new Response(f.stream()).bytes()).join(",")); }
        catch (e) { console.log((e as Error).name, (e as Error).message); }
      }
    }
  `,
  eof: `
    import { appendFileSync, file, fileFrom, writeFileSync } from "lith:fs";
    async function check(label: string, pending: Promise<unknown>): Promise<void> {
      try { await pending; console.log(label, "unexpected success"); }
      catch (e) { console.log(label, e instanceof DOMException, (e as Error).name); }
    }
    export async function run(): Promise<void> {
      const short = fileFrom({ name: "short", size: 4, lastModified: 0, async read(at: number, n: number) {
        return new Uint8Array([65, 66]).slice(at, at + n);
      } });
      console.log(await short.slice(0, 2).text(), (await short.slice(4).bytes()).length);
      await check("bytes", short.bytes());
      await check("buffer", short.arrayBuffer());
      await check("text", short.text());
      await check("stream", short.stream().getReader().read());
      await check("slice", short.slice(1, 3).text());
      await check("response", new Response(short).bytes());
      let calls = 0;
      const tail = fileFrom({ name: "tail", size: 1, lastModified: 0, async read() {
        calls++;
        return new Uint8Array([67]);
      } });
      await check("middle", new Blob(["prefix", short, tail]).bytes());
      console.log("tail", calls);

      writeFileSync("data", new Uint8Array(65539));
      const disk = file("data");
      const reader = disk.stream().getReader();
      console.log("first", (await reader.read()).value!.length);
      writeFileSync("data", new Uint8Array(65537));
      await check("truncated", reader.read());
      const next = disk.stream().getReader();
      console.log("again", (await next.read()).value!.length);
      appendFileSync("data", "xy");
      console.log("planned", (await next.read()).value!.length, (await next.read()).done);
      console.log("appended", (await disk.bytes()).length, await disk.slice(-2).text());
      writeFileSync("data", "42");
      console.log("shorter", await disk.json<number>(), disk.size);
      writeFileSync("data", "423");
      console.log("grown", await disk.text(), disk.size);
    }
  `,
  transfer: `
    import { fileFrom } from "lith:fs";
    import { serve } from "lith:http";
    export async function run(): Promise<void> {
      const seen = Promise.withResolvers<void>();
      const received = Promise.withResolvers<string>();
      const short = fileFrom({ name: "upload", size: 65537, lastModified: 0, async read(at: number, n: number) {
        if (at === 0) return new Uint8Array(n);
        await seen.promise;
        return new Uint8Array(0);
      } });
      const server = await serve({ port: 0 }, async (req: Request) => {
        if (req.method === "GET") return new Response(short);
        let total = 0;
        try {
          for await (const chunk of req.body!) {
            total += chunk.length;
            seen.resolve();
          }
          received.resolve("complete");
        } catch { received.resolve(total > 0 ? "interrupted" : "empty"); }
        return new Response("ok");
      });
      const url = "http://127.0.0.1:" + server.port;
      try {
        try { await fetch(url, { method: "POST", body: short }); }
        catch (e) { console.log("upload", e instanceof TypeError); }
        console.log("server", await received.promise);
        try { await (await fetch(url)).bytes(); }
        catch { console.log("download failed"); }
      } finally { await server.close(); }
    }
  `,
  disk: `
    import { file, writeFileSync } from "lith:fs";
    import { serve } from "lith:http";
    async function cut(body: ReadableStream<Uint8Array>, path: string): Promise<string> {
      const reader = body.getReader();
      const first = await reader.read();
      if (first.done || first.value.length === 0) return "empty";
      writeFileSync(path, "ab");
      try {
        while (!(await reader.read()).done) {}
        return "complete";
      } catch { return "interrupted"; }
    }
    export async function run(): Promise<void> {
      const download = file("download");
      const upload = file("upload");
      const received = Promise.withResolvers<string>();
      const server = await serve({ port: 0, maxBody: ${diskSize} }, async (req: Request) => {
        if (req.method === "GET") return new Response(download);
        const length = req.headers.get("content-length") ?? "missing";
        if (req.url.endsWith("/cut")) {
          const result = cut(req.body!, "upload").then(status => length + " " + status);
          received.resolve(result);
          return new Response(await result);
        }
        return new Response(length + " " + await req.text());
      });
      const url = "http://127.0.0.1:" + server.port;
      try {
        const first = await fetch(url);
        console.log("download", first.headers.get("content-length"), await cut(first.body!, "download"));
        const fresh = await fetch(url);
        console.log("fresh", fresh.status, fresh.headers.get("content-length"), await fresh.text());
        try { await fetch(url + "/cut", { method: "POST", body: upload }); }
        catch (e) { console.log("upload", e instanceof TypeError); }
        console.log("server", await received.promise);
        console.log("shorter", upload.size);
        writeFileSync("upload", "abc");
        const echo = await fetch(url, { method: "POST", body: upload });
        console.log("echo", await echo.text());
      } finally { await server.close(); }
    }
  `,
  internal: `
    export function run(): void {
      ${platformProbe}
      for (const o of all) console.log(o);
    }
  `,
  websocket: `
    import { serve, upgradeWebSocket } from "lith:http";
    export async function run(): Promise<void> {
      let got: () => void = () => {};
      const both = new Promise<void>((resolve) => { got = resolve; });
      let count = 0;
      const server = await serve({ port: 0 }, (req: Request) => {
        const { socket, response } = upgradeWebSocket(req);
        socket.binaryType = "arraybuffer";
        socket.onmessage = (e): void => {
          console.log(Array.from(new Uint8Array(e.data as ArrayBuffer)).join(","));
          if (++count === 2) got();
        };
        return response;
      });
      const client = new WebSocket("ws://127.0.0.1:" + server.port + "/");
      await new Promise<void>((resolve) => { client.onopen = (): void => resolve(); });
      const bytes = new Uint8Array(16);
      for (let i = 0; i < 16; i++) bytes[i] = i;
      client.send(new Float32Array(bytes.buffer, 4, 2));
      client.send(new DataView(bytes.buffer, 13, 3));
      try { client.send(new Uint8Array(new SharedArrayBuffer(2))); }
      catch (e) { console.log((e as Error).name); }
      await both;
      client.close();
      const before = client.bufferedAmount;
      client.send(new DataView(bytes.buffer, 1, 5));
      console.log(client.bufferedAmount - before);
      await server.close();
    }
  `,
  badrequest: `
    import { serve } from "lith:http";
    import { connect } from "lith:sockets";
    async function send(port: number, head: string): Promise<string> {
      const socket = connect({ hostname: "127.0.0.1", port });
      const writer = socket.writable.getWriter();
      await writer.write(new TextEncoder().encode(head + "\\r\\nConnection: close\\r\\n\\r\\n"));
      let text = "";
      for await (const chunk of socket.readable) text += new TextDecoder().decode(chunk);
      writer.releaseLock();
      await socket.close();
      return text.slice(9, 12) + " " + text.slice(text.indexOf("\\r\\n\\r\\n") + 4);
    }
    export async function run(): Promise<void> {
      const server = await serve({ port: 0 }, (req: Request) => new Response(req.url));
      const heads = [
        // a Host that would write the path of request.url
        "GET /public HTTP/1.1\\r\\nHost: a/admin?",
        "GET /public HTTP/1.1\\r\\nHost: a/admin#",
        "GET /public HTTP/1.1\\r\\nHost: a\\\\admin?",
        "GET /public/admin HTTP/1.1\\r\\nHost:",
        // a Host that used to end the process
        "GET / HTTP/1.1\\r\\nHost:",
        "GET / HTTP/1.1\\r\\nHost: a b",
        "GET / HTTP/1.1\\r\\nHost: x:99999",
        "GET / HTTP/1.1\\r\\nHost: u@h",
        "GET / HTTP/1.1\\r\\nHost: [",
        "GET / HTTP/1.1\\r\\nHost: a\\r\\nHost: b",
        "GET http://u@a/x HTTP/1.1\\r\\nHost: a",
        // accepted: the path is the request line's, and an absolute-form target names the authority
        "GET http://a/x?q HTTP/1.1\\r\\nHost: b",
        "GET https://a/x HTTP/1.1\\r\\nHost: b",
        "GET //a/x HTTP/1.1\\r\\nHost: [::1]:8",
        "GET /y HTTP/1.0",
      ];
      try {
        for (const head of heads) console.log((await send(server.port, head)).replace(":" + server.port, ":PORT"));
      } finally { await server.close(); }
    }
  `,
});

test("fileFrom reads only the requested intervals, including a local fetch body", () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "std-file-from-"));
  assert.deepEqual(files.run("intervals", { cwd: dir.path }).trim().split(/\r?\n/), [
    "photo image/png 123 3 0", "4294967298 3", "AAA", "1 65536", "65537 2", "65538", "4294967298 3", "AAA",
    "2 AB 4", "read 1 0 4", "read 1 1 3", "read 1 2 2", "read 1 3 1", "65,66,67,68",
    "read 5 0 4", "RangeError File read exceeded requested length", "read -1 0 4", "Error provider failed",
  ]);
});

test("Blob rejects premature EOF in callbacks, slices, composite parts and disk files", () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "std-blob-eof-"));
  assert.deepEqual(files.run("eof", { cwd: dir.path }).trim().split(/\r?\n/), [
    "AB 0", "bytes true NotReadableError", "buffer true NotReadableError", "text true NotReadableError",
    "stream true NotReadableError", "slice true NotReadableError", "response true NotReadableError",
    "middle true NotReadableError", "tail 0", "first 65536", "truncated true NotReadableError",
    "again 65536", "planned 1 true", "appended 65539 xy", "shorter 42 2", "grown 423 3",
  ]);
});

test("fetch and serve abort incomplete file bodies after a chunk has crossed loopback", () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "std-file-upload-"));
  assert.deepEqual(files.run("transfer", { cwd: dir.path }).trim().split(/\r?\n/), [
    "upload true", "server interrupted", "download failed",
  ]);
});

test("native file responses and uploads fail on truncation and plan the next body afresh", () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "std-disk-body-"));
  // Sparse files larger than the loopback buffers keep both sends in flight until the first read.
  for (const name of ["download", "upload"]) {
    const path = join(dir.path, name);
    writeFileSync(path, "");
    truncateSync(path, diskSize);
  }
  assert.deepEqual(files.run("disk", { cwd: dir.path }).trim().split(/\r?\n/), [
    `download ${diskSize} interrupted`, "fresh 200 2 ab", "upload true", `server ${diskSize} interrupted`, "shorter 2", "echo 3 abc",
  ]);
});

test("decompression stops at maxOutputLength, and HEAD on a file says its length", () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "std-limits-"));
  assert.deepEqual(files.run("limits", { cwd: dir.path }).trim().split(/\r?\n/), [
    "RangeError ERR_BUFFER_TOO_LARGE ok 100000",
    "RangeError ERR_BUFFER_TOO_LARGE RangeError ERR_BUFFER_TOO_LARGE",
    "RangeError ERR_BUFFER_TOO_LARGE RangeError ERR_BUFFER_TOO_LARGE",
    "RangeError ERR_OUT_OF_RANGE",
    "async true ERR_BUFFER_TOO_LARGE",
    "stream true ERR_BUFFER_TOO_LARGE",
    "stream 100000",
    "head 200 5",
  ]);
});

test("WebSocket send() over the outbound budget closes with 1009 instead of throwing", () => {
  // 16 MiB by default; a server's own limit bounds what it sends and what it receives
  assert.deepEqual(files.run("sendBudget").trim().split(/\r?\n/).map(line => line.trim()),
    ["got 4000000", "1000", "1009 outbound budget exceeded", "1009"]);
});

test("a cancelled stdin read takes nothing from the next reader", { timeout: 60000 }, async () => {
  const child = spawn(files.exe("stdinCancel"), ["stdinCancel"], { stdio: ["pipe", "pipe", "inherit"], timeout: 30000 });
  let out = "";
  child.stdout.setEncoding("utf8").on("data", chunk => {
    out += chunk;
    if (out === "cancelled\n") child.stdin.end("line\n");
  });
  const [code] = await once(child, "close");
  assert.deepEqual([code, out], [0, "cancelled\ngot line\n"]);
});

test("serve answers 400 to a bad Host, and the path of request.url is the request line's", () => {
  assert.deepEqual(files.run("badrequest").trimEnd().split("\n"), [
    ...Array(11).fill("400 Bad Request"),
    "200 http://a/x?q", "200 http://a/x", "200 http://[::1]:8//a/x", "200 http://127.0.0.1:PORT/y",
  ]);
});

test("WebSocket.send takes any BufferSource and sends the bytes of the view", () => {
  assert.deepEqual(files.run("websocket").trimEnd().split("\n"), ["TypeError", "4,5,6,7,8,9,10,11", "13,14,15", "5"]);
});

test("a std class keeps its internal fields out of Object.keys, JSON, spread, for-in and console.log", () => {
  const expected = [];
  const sink = { log: (...parts) => expected.push(parts.join(" ")) };
  Function("console", platformProbe.replaceAll(": unknown[]", "").replaceAll(" as object", ""))(sink);
  const lines = files.run("internal").trimEnd().split("\n");
  assert.deepEqual(lines.slice(0, platformObjects.length), expected);
  const logged = lines.slice(platformObjects.length).join("\n");
  // Headers show their entries, as in Node; nothing else tells what it holds inside.
  assert.deepEqual(logged.split("\n").filter(line => line.includes("secret-token")), ["Headers { authorization: 'secret-token' }"]);
  assert.doesNotMatch(logged, /__\w+:|\x02/);
});

const isMarked = node => [...node.modifiers ?? []].some(m => ts.isDecorator(m) && m.expression.getText() === "internal");
const isMember = node => ts.isPropertyDeclaration(node) || ts.isMethodDeclaration(node) || ts.isGetAccessorDeclaration(node) || ts.isSetAccessorDeclaration(node);
const isInternal = node => isMember(node) && (isMarked(node) || ts.isPropertyDeclaration(node) && isMarked(node.parent));

// The compiler refuses to mix a marked and an unmarked member where it sees both. A value of unknown type tells it nothing: a type of the
// library that declares the name without the mark would read a member that no object has.
test("a type of std does not declare the name of an internal member without its mark", () => {
  const root = new URL("../", import.meta.url), internal = new Set(), open = [], isPublic = new Set();
  for (const file of readdirSync(root, { recursive: true }).filter(name => name.endsWith(".ts") && !/(^|\/)(node_modules|test)\//.test(name))) {
    const tree = ts.parse(file, readFileSync(new URL(file, root), "utf8"));
    const visit = node => {
      const name = node.name?.getText(tree);
      if (isInternal(node)) internal.add(name);
      else if (ts.isPropertySignatureDeclaration(node) || ts.isMethodSignatureDeclaration(node) || isMember(node)) {
        if (file.endsWith(".d.ts")) isPublic.add(name);
        else if (!isMember(node)) open.push([name, file]);
      }
      node.forEachChild(visit);
    };
    visit(tree);
  }
  assert.ok(internal.size > 100 && isPublic.size > 100);
  assert.deepEqual(open.filter(([name]) => internal.has(name) && !isPublic.has(name)), []);
});

test("every std class with a __ member marks it @internal", () => {
  const src = new URL("../src/", import.meta.url);
  const unmarked = [];
  for (const file of readdirSync(src, { recursive: true }).filter(name => name.endsWith(".ts"))) {
    const tree = ts.parse(file, readFileSync(new URL(file, src), "utf8"));
    const visit = node => {
      if (isMember(node) && ts.isClassDeclaration(node.parent) && node.name.getText(tree).startsWith("__") && !isInternal(node)) unmarked.push(`${file}: ${node.name.getText(tree)}`);
      node.forEachChild(visit);
    };
    visit(tree);
  }
  assert.deepEqual(unmarked, []);
});

test("console.log and structuredClone of a Proxy invoke only the standard traps without probing internal property names", () => {
  const arr = {
    len: a => a.length, get: (a, i) => a[i], alloc: n => Array(n),
    set: (a, i, x) => { a[i] = x; }, setLen: (a, n) => { a.length = n; }, push: (a, x) => a.push(x),
  };
  const is = {
    array: Array.isArray, string: x => typeof x === "string", number: x => typeof x === "number",
    boolean: x => typeof x === "boolean", bigint: x => typeof x === "bigint",
    null: x => x === null, undefined: x => x === undefined, function: x => typeof x === "function",
  };
  const str = {
    len: s => s.length, code: (s, i) => s.charCodeAt(i), concat: (a, b) => a + b,
    equals: (a, b) => a === b, indexOf: (s, q, i) => s.indexOf(q, i), slice: (s, a, b) => s.slice(a, b),
  };
  const runtime = {
    objectGetProperty: (o, k) => Reflect.get(o, k),
    objectGetOwn: (o, k) => Reflect.get(o, k),
    objectHasProperty: (o, k) => Reflect.has(o, k),
    objectOwnKeys: o => Object.keys(o),
    reflectClassBase: () => undefined,
    stringUtf8Length: s => Buffer.byteLength(s),
    stringEncodeUtf8: (s, b) => b.write(s),
    hostWrite() {},
  };
  const shared = {
    "lith:internal:core": { arr, is, str, const: {}, bytes: { alloc: n => Buffer.alloc(n), store8: (b, i, v) => { b[i] = v; } }, f64: {}, big: {}, meta: {} },
    "lith:internal:runtime": runtime,
    "values/errors.js": { DOMException, Error, EvalError, RangeError, ReferenceError, SyntaxError, TypeError, URIError, __errorToString: String },
    "values/object.js": {
      __isModuleNamespace: () => false, __objAccessor: () => 0, __objClassName: () => "",
      __objHas: (o, k) => Object.hasOwn(o, k), __objKeys: o => Object.keys(o),
      __objSet: (o, k, v) => { o[k] = v; }, __objValue: (o, keys, i) => Reflect.get(o, keys[i]),
      __rt_spreadSet() {},
    },
    "values/core.js": {
      __arrayJoin: (a, sep) => a.join(sep), __className: () => "", __isPrimitive: () => false,
      __rt_toString: String, __tagOf: o => Reflect.has(o, "@\x01toStringTag") ? String(Reflect.get(o, "@\x01toStringTag")) : "",
      __toNumber: Number, __typedShown: () => null,
    },
    "values/util.js": {
      __StrBuf: class { #s = ""; push(s) { this.#s += s; } finish() { return this.#s; } },
      __strOfCode: c => String.fromCharCode(c),
    },
    "numbers/numconv.js": { __numberToString: String, parseFloat, parseInt },
    "numbers/math.js": { Math$round: Math.round },
    "text/cell-width.js": { __cellWidth: s => s.length },
    "text/string.js": { String$padEnd: (s, n, p) => s.padEnd(n, p), String$padStart: (s, n, p) => s.padStart(n, p) },
    "values/function.js": { Function$name: f => f.name },
    "serialization/json.js": { stringifyWithGap: JSON.stringify },
    "collections/collections.js": { Map, Set, __isMap: v => v instanceof Map, __isSet: v => v instanceof Set },
    "binary/buffer.js": {
      ArrayBuffer: { __stateOf: () => null }, DataView: { __stateOf: () => null },
      SharedArrayBuffer: { __stateOf: () => null }, __TypedArray: { __stateOf: () => null }, __sharedAlias: x => x,
    },
    "binary/buffer-codec.js": { typedView: () => null },
  };
  const { Console$log } = load("text/console", shared);
  const { structuredClone } = load("values/clone", shared);

  const recordTraps = (fn) => {
    const events = [];
    const proxy = new Proxy({ a: 1 }, {
      get(t, k, r) { events.push(`get:${String(k)}`); return Reflect.get(t, k, r); },
      has(t, k) { events.push(`has:${String(k)}`); return Reflect.has(t, k); },
      ownKeys(t) { events.push("ownKeys"); return Reflect.ownKeys(t); },
      getOwnPropertyDescriptor(t, k) { events.push(`desc:${String(k)}`); return Reflect.getOwnPropertyDescriptor(t, k); },
      getPrototypeOf(t) { events.push("proto"); return Reflect.getPrototypeOf(t); },
    });
    const out = fn(proxy);
    return { events, out };
  };

  const logged = recordTraps(p => Console$log(p));
  assert.deepEqual(logged.events, ["proto", "ownKeys", "desc:a", "has:@\x01toStringTag", "proto", "get:a"]);

  const cloned = recordTraps(p => structuredClone(p));
  assert.deepEqual(cloned.out, { a: 1 });
  assert.deepEqual(cloned.events, ["proto", "proto", "proto", "proto", "proto", "ownKeys", "desc:a", "get:a"]);
});
