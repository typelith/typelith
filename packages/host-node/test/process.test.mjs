// The Node host's lith:process: exact reads beyond its shared buffer, and a start that fails.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { setTimeout } from "node:timers/promises";
import { spawnPiped } from "../src/lith/process.mjs";

test("password lines on a pipe and unsupported group lifetime on the reference host", () => {
  const host = new URL("../src/lith/process.mjs", import.meta.url).href;
  const script = `import { readPassword, spawn } from ${JSON.stringify(host)};
    console.log(await readPassword("first"), await readPassword("second"));
    spawn("unused", [], { group: true, killOnParentExit: true });`;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", script], { input: "密😀\r\nb\n", encoding: "utf8", timeout: 10000 });
  assert.equal(r.stdout.trim(), "密😀 b");
  assert.match(r.stderr, /LITH-REFERENCE-UNMAPPED lith:process spawn .*killOnParentExit/);
  assert.equal(r.status, 1);
});

test("the three standard stream factories return the exported classes", () => {
  const module = new URL("../src/lith/process.mjs", import.meta.url).href;
  const code = `
    import { stdin, stdout, stderr, StandardInput, StandardOutput } from ${JSON.stringify(module)};
    import assert from "node:assert/strict";
    const input = stdin(), output = stdout();
    assert.ok(input instanceof StandardInput);
    assert.ok(output instanceof StandardOutput);
    assert.ok(stderr() instanceof StandardOutput);
    await input.pipeTo(output);
  `;
  assert.equal(execFileSync(process.execPath, ["--input-type=module", "-e", code], { input: "abc", encoding: "utf8" }), "abc");
});

const MIB = 1 << 20;
// Byte i is i mod 251 for `length` bytes, then MARK
const child = length => spawnPiped(process.execPath, ["-e", `process.stdout.write(Buffer.from(Uint8Array.from({ length: ${length} }, (_, i) => i % 251)));process.stdout.write("MARK")`]);

test("an exact read of any length gives every byte, and the next read goes on after it", () => {
  for (const length of [0, MIB - 1, MIB, MIB + 1, 2 * MIB + 1]) {
    const c = child(length);
    const bytes = c.readExactSync(length);
    assert.equal(bytes.length, length);
    assert.ok(bytes.every((b, i) => b === i % 251), String(length));
    assert.equal(new TextDecoder().decode(c.readExactSync(4)), "MARK", String(length));
    assert.equal(c.waitSync().status, 0);
  }
  // One that cannot be met takes nothing
  const c = child(MIB + 1);
  assert.throws(() => c.readExactSync(2 * MIB), /EOF/);
  assert.equal(c.readExactSync(MIB + 5).length, MIB + 5);
  c.waitSync();
});

test("a start that fails leaves no thread behind", { skip: process.platform !== "linux" && "Linux only" }, async () => {
  const threads = () => readdirSync("/proc/self/task").length;
  spawnPiped(process.execPath, ["-e", ""]).waitSync();
  await setTimeout(500);
  const before = threads();
  for (let i = 0; i < 20; i++) assert.throws(() => spawnPiped("/no/such/command"), /ENOENT/);
  assert.throws(() => spawnPiped("a\0b"), /null bytes/);
  for (let i = 0; i < 100 && threads() > before; i++) await setTimeout(50);
  assert.ok(threads() <= before, `${threads()} threads, ${before} before`);
  assert.equal(spawnPiped(process.execPath, ["-e", ""]).waitSync().status, 0);
});

test("spawn of a program that is not there throws, as the native host does", async () => {
  const { spawn } = await import("../src/lith/process.mjs");
  assert.throws(() => spawn("/nowhere/program"), { code: "ENOENT" });
});

test("a served GET that claims a body reaches the handler without one", async t => {
  const { serve } = await import("../src/lith/http.mjs");
  const { request } = await import("node:http");
  const server = await serve({ host: "127.0.0.1", port: 0 }, r => new Response(String(r.body)));
  t.after(() => server.close());
  const text = await new Promise((resolve, reject) => {
    const q = request({ port: server.port, host: "127.0.0.1", method: "GET", headers: { "content-length": "2" } }, res => {
      let all = "";
      res.on("data", d => { all += d; });
      res.on("end", () => resolve(all));
    });
    q.on("error", reject);
    q.end("hi");
  });
  assert.equal(text, "null");
});
