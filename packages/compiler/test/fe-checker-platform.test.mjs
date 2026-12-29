import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { createNodeReadonlyFs } from "../../host-node/src/frontend-host.mjs";
import { openChecker } from "../../../tools/lib/checker.mjs";
import {
  createFrontendSession, InlineSerialWorkerPool, InMemoryFrontendCacheStore, NoopMacroRunner,
} from "../src/fe/index.ts";
import { LITH_TSCONFIG } from "./support/front-end.mjs";

test("package resolves only its target wrapper and checks its contract", async t => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "d88-host-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  cpSync(join(import.meta.dirname, "fixtures/platform-package"), dir, { recursive: true });
  const manifest = join(dir, "package.json");
  const pkg = JSON.parse(readFileSync(manifest, "utf8"));
  const routes = pkg.imports["#host"];
  // A non-platform condition and the base lith condition must survive filtering.
  pkg.imports["#probe"] = { lith: { "lith-example": "./src/index.ts" } };
  writeFileSync(manifest, JSON.stringify(pkg));
  const tsconfigPath = join(dir, "tsconfig.json");
  writeFileSync(tsconfigPath, JSON.stringify({
    extends: LITH_TSCONFIG, files: ["main.ts"],
    compilerOptions: { module: "NodeNext", customConditions: ["lith-example", ...Object.keys(routes).filter(k => k !== "default")] },
  }));
  writeFileSync(join(dir, "main.ts"), 'import { label } from "platform-example"; import { label as probe } from "#probe"; label(); probe();');
  async function compile(targetOs) {
    const checker = openChecker(dir, { targetOs });
    const session = createFrontendSession(
      { tsconfigPath, stdRoot: resolve(import.meta.dirname, "../../std") },
      { fs: createNodeReadonlyFs(), checker, cache: new InMemoryFrontendCacheStore(),
        workers: new InlineSerialWorkerPool(), macros: new NoopMacroRunner() },
    );
    try { return await session.compile(); } finally { await session.dispose(); }
  }
  async function expectWrapper(os, wrapper) {
    const out = await compile(os);
    assert.equal(out.ok, true, JSON.stringify(out.diagnostics));
    const paths = [...out.hirModules.keys()].filter(k => k.includes("src/host/") || k.includes("src/gen/"));
    assert.ok(paths.some(k => k.endsWith(`src/host/${wrapper}.ts`)), String(paths));
    if (wrapper !== "unsupported") assert.ok(paths.some(k => k.endsWith(`src/gen/${wrapper}.gen.ts`)), String(paths));
    assert.equal(paths.length, wrapper === "unsupported" ? 1 : 2);
  }
  for (const os of ["ios", "macos", "android", "linux", "windows"]) await expectWrapper(os, os);
  await expectWrapper(undefined, "unsupported");

  const ios = join(dir, "src/host/ios.ts");
  writeFileSync(ios, readFileSync(ios, "utf8").replace("label()", "label(extra: number)"));
  const bad = await compile("ios");
  assert.equal(bad.ok, false);
  assert.ok(bad.diagnostics.some(d => d.code === "TS1360"), JSON.stringify(bad.diagnostics));

  delete routes["lith-ios"];
  delete routes["lith-macos"];
  writeFileSync(manifest, JSON.stringify(pkg));
  for (const os of ["ios", "macos"]) await expectWrapper(os, "darwin");
});
