// A project with no tsconfig.json compiles under the built-in default config. The checker then returns no options, and
// that state stays visible: TSS0003 is asserted only against a config file, while the target's platform conditions
// ("lith", lith-<os>) travel beside the options (ParsedConfig.conditions) into the default config.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  DEFAULT_LIB_FILES, InMemoryFrontendCacheStore, InlineSerialWorkerPool, NoopMacroRunner,
  createFrontendSession, stdRootsOf,
} from "../src/fe/index.ts";
import { createNodeReadonlyFs } from "../../host-node/src/frontend-host.mjs";
import { openChecker } from "../../../tools/lib/checker.mjs";

const STD_ROOT = join(resolve(dirname(fileURLToPath(import.meta.url)), "../../.."), "packages", "std");
const fs = createNodeReadonlyFs();
function withProject(body) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "lith-notscfg-")));
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "demo", type: "module" }));
  writeFileSync(join(dir, "main.ts"), "const n: number = 2;\nconsole.log(n * 21);\n");
  return body(dir).finally(() => rmSync(dir, { recursive: true, force: true }));
}

async function compileWithoutTsconfig(dir, targetOs) {
  const checker = openChecker(dir, { targetOs });
  const session = createFrontendSession(
    { stdRoot: STD_ROOT, projectRoot: dir, entryFiles: [join(dir, "main.ts")] },
    { fs, checker, cache: new InMemoryFrontendCacheStore(), workers: new InlineSerialWorkerPool(), macros: new NoopMacroRunner() },
  );
  try {
    return await session.compile();
  } finally {
    await session.dispose();
  }
}

describe("no tsconfig.json (real checker)", () => {
  for (const targetOs of [undefined, "android", "ios"]) {
    it(`a program with no tsconfig.json compiles with 0 TSS0003 (target ${targetOs ?? "host"})`, async () => {
      await withProject(async (dir) => {
        const out = await compileWithoutTsconfig(dir, targetOs);
        assert.deepEqual(out.ok ? [] : out.diagnostics.map((d) => `${d.code} ${d.message}`), []);
        assert.equal(out.ok, true);
      });
    });
  }

  it("lithConfig without a config file: options stay absent, the platform conditions are carried beside them", async () => {
    await withProject(async (dir) => {
      for (const [targetOs, want] of [[undefined, ["lith"]], ["android", ["lith", "lith-android"]], ["ios", ["lith", "lith-ios", "lith-darwin"]]]) {
        const client = openChecker(dir, { targetOs });
        const cfg = await client.projectConfig({ libDir: stdRootsOf(STD_ROOT, fs).stdLibDir, defaultLibs: DEFAULT_LIB_FILES });
        assert.equal(cfg.options, undefined, String(targetOs));
        assert.deepEqual(cfg.conditions, want, String(targetOs));
        await client.close();
      }
    });
  });
});
