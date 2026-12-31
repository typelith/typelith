// fe-t2-macro.test.mjs exercises reportWarning with a synthetic macro.
// The real Lapis diagnostic is an error, the same in a cold and in a cached round.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { defaultCacheDir } from "../../host-node/src/cache-root.mjs";
import { nativeLith } from "../../../tools/lib/native-lith.mjs";
import { rustTriple } from "../src/driver/project/prefix.ts";
import { failInGate } from "./support/front-end.mjs";

const root = resolve(import.meta.dirname, "../../..");
process.env.LITH_TIMING = "1"; // whether `lith` loaded its macro program or compiled it
const triple = rustTriple(process.platform, process.arch);

function prefixOrUndefined() {
  try {
    return execFileSync(process.execPath, ["tools/lith-native.mjs", "prefix"], { cwd: root, encoding: "utf8" }).trim();
  } catch {
    return undefined;
  }
}

const prefix = prefixOrUndefined();
const lapisArchive = prefix === undefined ? undefined : join(prefix, "lib", "lith", triple, "shards", "lapis-core.a");

function writeApp(dir, mainText) {
  writeFileSync(join(dir, "package.json"), JSON.stringify({
    name: "warn-app",
    private: true,
    type: "module",
    dependencies: { "@lapisui/core": `file:${join(root, "packages/lapis")}` },
    lith: { macros: { "@lapisui/compiler": {} } },
  }));
  const lapisSrc = (p) => [join(root, "packages/lapis/src", p)];
  writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({
    extends: join(root, "packages/tsconfig/tsconfig.json"),
    compilerOptions: {
      moduleDetection: "force", module: "NodeNext", customConditions: ["typelith", "lith"], jsx: "react-jsx", jsxImportSource: "@lapisui/core",
      paths: {
        "@lapisui/compiler/style": [join(root, "packages/lapis-compiler/src/style.ts")],
        "@lapisui/core": lapisSrc("index.ts"), "@lapisui/core/signals": lapisSrc("signals/index.ts"),
        "@lapisui/core/native": lapisSrc("native.ts"), "@lapisui/core/native-test": lapisSrc("host/testing/probe.ts"), "@lapisui/core/jsx-runtime": lapisSrc("jsx-runtime.ts"),
        "@lapisui/core/components": lapisSrc("components/index.ts"),
      },
    },
    files: ["main.tsx"],
  }));
  writeFileSync(join(dir, "main.tsx"), mainText);
}

const BAD = `import { View, Text } from "@lapisui/core";
export function Row() {
  return <View class="flex-row gap-2"><Text>a</Text><Text>b</Text></View>;
}
`;
const GOOD = `import { View, Text } from "@lapisui/core";
export function Row() {
  return <View class="flex flex-row gap-2"><Text>a</Text><Text>b</Text></View>;
}
`;

const missingArchive = !lapisArchive || !existsSync(lapisArchive)
  ? "NOT RUN: missing Lapis archive or prefix" : false;
if (missingArchive) failInGate([missingArchive]);

// The macro program comes from the shared compile cache, where any change to its sources misses. The
// checked file is in no cache: its text is new in every run.
test("UI-V2-1: cold and cached flex diagnostics", { skip: missingArchive }, () => {
  const fresh = text => text + "// " + randomUUID() + "\n";
  const run = (at = dir) =>
    spawnSync(nativeLith(), ["check", "--project", join(at, "tsconfig.json"), "--cache-dir", defaultCacheDir()], { cwd: at, encoding: "utf8" });
  let diagnostic;
  const dir = mkdtempSync(join(tmpdir(), "lith-warn-"));
  try {
    writeApp(dir, fresh(BAD));
    for (const round of ["cold", "cached"]) {
      const r = run();
      assert.equal(r.status, 1, r.stderr);
      const lines = r.stderr.match(/main\.tsx:\d+:\d+: .*TSS0011: .*$/gm) ?? [];
      assert.equal(lines.length, 1, r.stderr);
      assert.match(lines[0], /class 'flex-row' only applies to a flex container/);
      assert.doesNotMatch(r.stderr, /TSS0018/);
      diagnostic ??= lines[0];
      assert.equal(lines[0], diagnostic, round);
      if (round === "cached") assert.match(r.stderr, /^macro timing \(warm\)/m, "`lith` compiled its macro program again");
    }
    writeApp(dir, fresh(GOOD));
    const good = run();
    assert.equal(good.status, 0, good.stderr);
    assert.doesNotMatch(good.stderr, /TSS0018/, "flex flex-row is not warned about");
    // A project at another depth has the same macro program
    const deeper = join(dir, "a/b/c");
    mkdirSync(deeper, { recursive: true });
    writeApp(deeper, fresh(GOOD));
    for (const [at, where] of [[deeper, "the deeper project"], [dir, "the first project after it"]]) {
      const r = run(at);
      assert.equal(r.status, 0, r.stderr);
      assert.match(r.stderr, /^macro timing \(warm\)/m, where + " compiled the macro program again");
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
