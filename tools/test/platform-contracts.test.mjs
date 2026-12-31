import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stringWidth } from "../../packages/host-node/src/lith/cli.mjs";

test("terminal hyperlinks do not add cells", () => {
  assert.equal(stringWidth("\x1b]8;;https://example.org\x07abc\x1b]8;;\x07"), 3);
});

test("desktop session takes the portal backend from PATH", { skip: process.platform === "linux" ? false : "Linux only" }, async t => {
  const old = process.env.PATH;
  t.after(() => { process.env.PATH = old; });
  const { sessionSkip } = await import("../platform-env/linux-session.mjs");
  using dir = mkdtempDisposableSync(join(tmpdir(), "portal-"));
  process.env.PATH = dir.path;
  assert.match(String(sessionSkip(["portal"])), /xdg-desktop-portal-gtk/);
  writeFileSync(join(dir.path, "xdg-desktop-portal-gtk"), "");
  assert.doesNotMatch(String(sessionSkip(["portal"])), /xdg-desktop-portal-gtk/);
});

test("reference follows a worker entry for hashing and Node execution", async () => {
  const { mkdtempDisposableSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { nodeRun, srcHash } = await import("../corpus/reference.mjs");
  const shims = await import("../corpus/shims.mjs");
  using work = mkdtempDisposableSync(join(tmpdir(), "reference-"));
  const file = join(work.path, "main.ts");
  const child = join(work.path, "child.ts");
  writeFileSync(file, 'import { Worker } from "lith:worker"; new Worker(new URL("./child.ts", import.meta.url));');
  writeFileSync(child, "console.log(1)");
  const before = srcHash(file, [], shims);
  writeFileSync(child, "console.log(2)");
  assert.notEqual(srcHash(file, [], shims), before);
  const result = nodeRun({ file, suite: ".", directives: { includes: [], nodeFlags: [] }, timeoutMs: 5000 }, shims, work.path);
  assert.equal(result.code, 0);
  assert.equal(result.stdout.toString().trim(), "2");
});

test("an idle composite never roots itself via its sources", async () => {
  const { readFileSync } = await import("node:fs");
  const ts = await import("../lib/typescript.mjs");
  const src = readFileSync(new URL("../../packages/std/src/streams/abort.ts", import.meta.url), "utf8");
  const { outputText } = ts.transpile(src, { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS });
  const lib = {};
  Function("exports", "require", outputText)(lib, () => ({
    internal: () => {}, reflect: () => {}, __PlatformObject: class {}, EventTarget: class extends EventTarget { __hasAbortListener() { return true; } },
    Error, Event, DOMException, weakCell: v => new WeakRef(v), weakDeref: c => c.deref(), is: { undefined: v => v === undefined },
  }));
  const a = new lib.AbortController(), b = new lib.AbortController();
  const idle = lib.AbortSignal.any([a.signal]);
  const active = lib.AbortSignal.any([idle, b.signal]);
  let seen;
  active.addEventListener("abort", () => { seen = active.reason; });
  b.abort("b");
  assert.equal(seen, "b");
  assert.equal(a.signal.__algorithms.length, 0);
  a.abort("a");
  assert.equal(idle.reason, "a");
  assert.equal(active.reason, "b");
});

