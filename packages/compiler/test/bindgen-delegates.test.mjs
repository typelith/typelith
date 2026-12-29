import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { runBindgen } from "../src/bindgen/cli.ts";
import { NOTIFICATIONS, ODD } from "../../../tests/bindgen/winmd/fixtures.mjs";
import { writeWinmd } from "../../../tests/bindgen/winmd/winmd-writer.mjs";

function generate(fixture, roots, ...options) {
  const out = new Map();
  let log = "";
  const host = { join, resolvePath: p => p, exists: p => p === "in.winmd", mkdirp() {}, stdout: text => { log += text; },
    compilerSrc: resolve(import.meta.dirname, "../src"),
    readFile: p => p === "in.winmd" ? writeWinmd(fixture) : readFileSync(p),
    writeFile: (p, data) => out.set(p, data) };
  runBindgen(host, ["winmd", "in.winmd", "--module", "odd", "--roots", roots, ...options]);
  return { out, log };
}

// The runtime has one delegate vtable, Invoke(this, word, word), whose calls are posted to the program: nothing can answer
// a delegate that returns a value, and a double arrives in another register class (IA-05).
test("a delegate the runtime's vtable cannot serve is refused when it is generated, in a package as on its own", () => {
  for (const options of [[], ["--package"]]) {
    const { out, log } = generate(ODD, "StringBag", ...options);
    const text = [...out].filter(([path]) => path.endsWith(".gen.ts")).map(([, data]) => data).join("\n");
    assert.match(text, /StringBag\.join/, "the rest of the class is projected");
    assert.doesNotMatch(text, /StringBag\.(ask|watch)\b/, options.join());
    assert.doesNotMatch(text, /"native-sync"|"deferred"/);
    assert.match(log, /IOdd\.Ask: the delegate Lith\.Fixture\.Answer returns a value/);
    assert.match(log, /IOdd\.Watch: the delegate Lith\.Fixture\.Moved takes other than two integer \/ pointer arguments/);
    assert.deepEqual([...out.keys()].filter(path => path.endsWith(".h")), [], "no vtables of another shape");
    // naming a refused member is an error of the run
    assert.throws(() => generate(ODD, "StringBag", ...options, "--members", "StringBag=ask"), /ask/);
  }
  for (const mode of ["deferred", "native-sync"])
    assert.throws(() => generate(ODD, "StringBag", "--callback", "Lith.Fixture.IOdd.Watch.handler=" + mode), /--callback/);
});

test("a typed event handler is the same in a package as on its own", () => {
  const rows = ({ out }) => [...out].flatMap(([, data]) => String(data).match(/^.*"delegate":.*$/gm) ?? []);
  const alone = rows(generate(NOTIFICATIONS, "ToastNotification"));
  assert.ok(alone.length >= 2);
  assert.deepEqual(rows(generate(NOTIFICATIONS, "ToastNotification", "--package")), alone);
});

test("the package exposes streaming Source and asynchronous-only Lease to host wrappers", () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), "bindgen-contract-"));
  const dir = tmp.path;
  for (const [path, data] of generate(ODD, "StringBag", "--package").out) {
    const file = join(dir, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, data);
  }
  const host = join(dir, "src/host/windows.ts");
  mkdirSync(dirname(host));
  const code = `import type { Lease, Source, Feed } from "../gen/windows.gen.js";
export async function read(source: Source, items: Feed<string>, signal: AbortSignal) {
  await using lease: Lease = items;
  const stream: ReadableStream<Uint8Array> = await source.openStream({ signal });
  return stream;
}`;
  const args = [resolve(import.meta.dirname, "../../../node_modules/typescript7/bin/tsc"), "--ignoreConfig",
    "--noEmit", "--strict", "--target", "esnext", "--module", "esnext", "--moduleResolution", "bundler", host];
  writeFileSync(host, code);
  execFileSync(process.execPath, args);
  writeFileSync(host, code.replace("await using", "using"));
  const bad = spawnSync(process.execPath, args, { encoding: "utf8" });
  assert.notEqual(bad.status, null, bad.signal);
  assert.notEqual(bad.status, 0);
  assert.match(bad.stdout + bad.stderr, /TS2850/);
});
