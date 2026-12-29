// Required checker options are only asserted, never filled in memory. With a tsconfig.json, a missing or false one reports TSS0003 (on tsconfig.json);
// without a tsconfig.json the built-in default is used; @typelith/tsconfig matches the table of required-options.ts item by item; projects in the repository set these options explicitly.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempDisposableSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  InMemoryFrontendCacheStore,
  InlineSerialWorkerPool,
  NoopMacroRunner,
  createFrontendSession,
} from "../src/fe/index.ts";
import {
  LITH_REQUIRED_CHECKER_OPTIONS,
  checkRequiredCompilerOptions,
  defaultCompilerOptions,
  enforcedCheckerOptions,
} from "../src/fe/spec/required-options.ts";
import { createNodeReadonlyFs } from "../../host-node/src/frontend-host.mjs";
import { openChecker } from "../../../tools/lib/checker.mjs";
import { LITH_TSCONFIG, resolveProject } from "./support/front-end.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const LITH = resolve(HERE, "../../..");
const STD_ROOT = join(LITH, "packages", "std");
const fs = createNodeReadonlyFs();

async function withProject(files, body) {
  using tmp = mkdtempDisposableSync(join(tmpdir(), "lith-tscfg-"));
  const dir = realpathSync(tmp.path);
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "demo", type: "module" }));
  writeFileSync(join(dir, "main.ts"), "export const x = 1;\n");
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  return await body(dir);
}

/** tsconfig is parsed by the checker (lithConfig), the same path as FrontendSession startup */
function resolveIn(dir) {
  return resolveProject({ tsconfigPath: join(dir, "tsconfig.json"), stdRoot: STD_ROOT });
}

/** The checker options among those the checker parsed (without the configFilePath the checker records) */
const checkerOptionsOf = (options) => Object.fromEntries(Object.entries(options).filter(([k]) => k !== "configFilePath"));

/** 1-based line of the diagnostic start and the source snippet there (ASCII config, byte offset equals character offset). */
function locate(dir, d) {
  const text = readFileSync(join(dir, "tsconfig.json"), "utf8");
  return { line: text.slice(0, d.utf8Pos).split("\n").length, at: text.slice(d.utf8Pos, d.utf8End) };
}

const tss0003 = (res) => res.diagnostics.filter((d) => d.code === "TSS0003");

describe("required checker options (TSS0003)", () => {
  it("the required checker options include unchecked indexed access", () => {
    assert.deepEqual(enforcedCheckerOptions(), [
      "strict", "exactOptionalPropertyTypes", "noUncheckedIndexedAccess", "noImplicitReturns", "noImplicitOverride",
      "useDefineForClassFields", "isolatedModules", "verbatimModuleSyntax",
    ]);
    assert.deepEqual(LITH_REQUIRED_CHECKER_OPTIONS.filter((o) => !o.enforced).map((o) => o.name), []);
  });

  it("reports TSS0003 on an explicitly disabled noUncheckedIndexedAccess", () => {
    const config = {
      configFile: "tsconfig.json", errors: [],
      options: { ...defaultCompilerOptions(), noUncheckedIndexedAccess: false },
      spans: { "compilerOptions.noUncheckedIndexedAccess": [12, 38] },
    };
    const diagnostics = checkRequiredCompilerOptions(config);
    assert.equal(diagnostics.length, 1);
    assert.equal(diagnostics[0].code, "TSS0003");
    assert.match(diagnostics[0].message, /'noUncheckedIndexedAccess: true'.*is false/);
    assert.equal(diagnostics[0].utf8Pos, 12);
  });

});

describe("TSS0003 with the checker parsing tsconfig.json (real checker, lithConfig)", () => {
  it("@typelith/tsconfig declares exactly the enforced options, all true", async () => {
    const pkg = join(LITH, "packages", "tsconfig");
    assert.equal(JSON.parse(readFileSync(join(pkg, "package.json"), "utf8")).name, "@typelith/tsconfig");
    const { config } = await resolveProject({ tsconfigPath: join(pkg, "tsconfig.json"), stdRoot: STD_ROOT, entryFiles: [] });
    // the package's tsconfig names no files: the checker's TS18003 is its only complaint
    assert.deepEqual(config.errors.map((e) => e.code), ["TS18003"]);
    assert.deepEqual(Object.keys(config.spans).filter((k) => !k.includes(".")), ["compilerOptions"]);
    // the checker client installs the base "lith" condition (no target: no lith-<os>)
    assert.deepEqual(checkerOptionsOf(config.options), { ...defaultCompilerOptions(), customConditions: ["lith"] });
  });

  it("every option missing: one TSS0003 per option, at compilerOptions, naming the option and @typelith/tsconfig", async () => {
    await withProject({ "tsconfig.json": '{\n  "compilerOptions": {\n    "moduleDetection": "force"\n  },\n  "files": ["main.ts"]\n}\n' }, async (dir) => {
      const diags = tss0003(await resolveIn(dir));
      assert.deepEqual(diags.map((d) => /'(\w+): true'/.exec(d.message)?.[1]).sort(), [...enforcedCheckerOptions()].sort());
      for (const d of diags) {
        assert.equal(d.file, join(dir, "tsconfig.json"));
        assert.match(d.message, /^lith requires the compiler option '\w+: true' \(it is not set\); set it in tsconfig\.json or add "extends": "@typelith\/tsconfig"\.$/);
        assert.deepEqual(locate(dir, d), { line: 2, at: '"compilerOptions"' });
      }
    });
  });

  it("an option set to false: TSS0003 on that key's line; nothing is turned on in memory", async () => {
    const cfg = { extends: LITH_TSCONFIG, compilerOptions: { noImplicitReturns: false }, files: ["main.ts"] };
    await withProject({ "tsconfig.json": JSON.stringify(cfg, null, 2) }, async (dir) => {
      const res = await resolveIn(dir);
      const diags = tss0003(res);
      assert.equal(diags.length, 1);
      assert.match(diags[0].message, /'noImplicitReturns: true' \(it is false\)/);
      assert.deepEqual(locate(dir, diags[0]), { line: 4, at: '"noImplicitReturns"' });
      assert.equal(res.spec.compilerOptions.noImplicitReturns, false);
    });
  });

  it("a false inherited through extends is reported at the extends property", async () => {
    await withProject({
      "base.json": JSON.stringify({ extends: LITH_TSCONFIG, compilerOptions: { verbatimModuleSyntax: false } }),
      "tsconfig.json": '{\n  // project\n  "extends": "./base.json",\n  "files": ["main.ts"]\n}\n',
    }, async (dir) => {
      const diags = tss0003(await resolveIn(dir));
      assert.equal(diags.length, 1);
      assert.match(diags[0].message, /'verbatimModuleSyntax: true'/);
      assert.deepEqual(locate(dir, diags[0]), { line: 3, at: '"extends"' });
    });
  });

  it("weakening strict through a member switch is TSS0003", async () => {
    const cfg = { extends: LITH_TSCONFIG, compilerOptions: { strictNullChecks: false }, files: ["main.ts"] };
    await withProject({ "tsconfig.json": JSON.stringify(cfg, null, 2) }, async (dir) => {
      const diags = tss0003(await resolveIn(dir));
      assert.equal(diags.length, 1);
      assert.match(diags[0].message, /'strictNullChecks' not to weaken 'strict' \(it is false\)/);
      assert.equal(locate(dir, diags[0]).at, '"strictNullChecks"');
    });
  });

  it('"extends": "@typelith/tsconfig" through node_modules satisfies the assertion', async () => {
    await withProject({ "tsconfig.json": JSON.stringify({ extends: "@typelith/tsconfig", files: ["main.ts"] }) }, async (dir) => {
      // packed into node_modules as in a user project: node_modules/@typelith/tsconfig → packages/tsconfig
      const nm = join(dir, "node_modules", "@typelith");
      mkdirSync(nm, { recursive: true });
      symlinkSync(join(LITH, "packages", "tsconfig"), join(nm, "tsconfig"));
      const res = await resolveIn(dir);
      assert.deepEqual(res.diagnostics, []);
      assert.equal(res.spec.compilerOptions.strict, true);
    });
  });

  it("no tsconfig.json: the built-in default config has every required option on", async () => {
    const res = await resolveProject({ stdRoot: STD_ROOT, entryFiles: [join(STD_ROOT, "src", "index.ts")] });
    assert.deepEqual(res.diagnostics, []);
    assert.deepEqual(res.spec.compilerOptions, defaultCompilerOptions());
  });

  it("the checkout's own projects declare the options (lith, std, trace corpus)", async () => {
    for (const rel of ["tsconfig.json", "packages/std/tsconfig.json", "tests/trace/tsconfig.json"]) {
      const res = await resolveProject({ tsconfigPath: join(LITH, rel), stdRoot: STD_ROOT, entryFiles: [] });
      assert.deepEqual(tss0003(res), [], rel);
      for (const name of enforcedCheckerOptions()) assert.equal(res.config.options[name], true, `${rel}: ${name}`);
    }
  });


  it("the session stops before the checker with TSS0003 at tsconfig.json line:col", async () => {
    using tmp = mkdtempDisposableSync(join(tmpdir(), "lith-tscfg-"));
    const dir = realpathSync(tmp.path);
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "demo", type: "module" }));
    writeFileSync(join(dir, "main.ts"), "console.log(1);\n");
    writeFileSync(join(dir, "tsconfig.json"), '{\n  "extends": "' + LITH_TSCONFIG + '",\n  "compilerOptions": {\n    "isolatedModules": false\n  },\n  "files": ["main.ts"]\n}\n');
    const checker = openChecker(dir);
    const session = createFrontendSession(
      { tsconfigPath: join(dir, "tsconfig.json"), stdRoot: STD_ROOT },
      { fs, checker, cache: new InMemoryFrontendCacheStore(), workers: new InlineSerialWorkerPool(), macros: new NoopMacroRunner() },
    );
    try {
      const out = await session.compile();
      assert.equal(out.ok, false);
      assert.deepEqual(
        out.diagnostics.map((d) => `${d.code} ${d.line}:${d.col}`),
        ["TSS0003 4:5"],
      );
    } finally {
      await session.dispose();
    }
  });

  it("a session keeps reporting a broken configuration while only sources change, and recovers when it is repaired", async () => {
    await withProject({}, async (dir) => {
      const config = join(dir, "tsconfig.json");
      const main = join(dir, "main.ts");
      const write = (isolatedModules) => writeFileSync(config, JSON.stringify({ extends: LITH_TSCONFIG, compilerOptions: { isolatedModules }, files: ["main.ts"] }));
      write(true);
      const checker = openChecker(dir);
      const session = createFrontendSession({ tsconfigPath: config, stdRoot: STD_ROOT },
        { fs, checker, cache: new InMemoryFrontendCacheStore(), workers: new InlineSerialWorkerPool(), macros: new NoopMacroRunner() });
      const codes = async (path) => (await session.compile({ changes: [{ path, kind: "update" }] })).diagnostics.map((d) => d.code);
      try {
        assert.equal((await session.compile()).ok, true);
        write(false);
        assert.deepEqual(await codes(config), ["TSS0003"]);
        writeFileSync(main, "export const x = 2;\n");
        assert.deepEqual(await codes(main), ["TSS0003"]);
        write(true);
        assert.deepEqual(await codes(config), []);
      } finally {
        await session.dispose();
      }
    });
  });

  it("a session asks for the project its client names, also through a client that only forwards (IC-09)", async () => {
    await withProject({ "tsconfig.json": JSON.stringify({ extends: LITH_TSCONFIG, files: ["main.ts"] }), "main.ts": "console.log(1);\n" }, async (dir) => {
      const inner = openChecker(dir);
      const asked = new Set();
      let closed = 0;
      const client = {
        get currentSnapshot() { return inner.currentSnapshot; },
        get currentProject() { return inner.currentProject === undefined ? undefined : inner.currentProject + 1000; },
        projectConfig: (req) => inner.projectConfig(req),
        syncSnapshot: (...args) => inner.syncSnapshot(...args),
        moduleGraph: (req) => (asked.add(req.project), inner.moduleGraph({ ...req, project: inner.currentProject })),
        sourceFileNames: (snapshot, project) => (asked.add(project), inner.sourceFileNames(snapshot, inner.currentProject)),
        emitModulesTir: (req) => (asked.add(req.project), inner.emitModulesTir({ ...req, project: inner.currentProject })),
        releaseSnapshot: (snapshot) => inner.releaseSnapshot(snapshot),
        close: () => (closed++, inner.close()),
      };
      const session = createFrontendSession({ tsconfigPath: join(dir, "tsconfig.json"), stdRoot: STD_ROOT },
        { fs, checker: client, cache: new InMemoryFrontendCacheStore(), workers: new InlineSerialWorkerPool(), macros: new NoopMacroRunner() });
      let named;
      try {
        assert.deepEqual((await session.compile()).diagnostics.map((d) => d.code), []);
        named = client.currentProject;
      } finally {
        await session.dispose();
      }
      assert.deepEqual([...asked], [named]);
      assert.equal(closed, 1);
    });
  });

  it("a named tsconfig.json for which the checker gives neither options nor an error is not a project with default options", async () => {
    await withProject({ "tsconfig.json": JSON.stringify({ extends: LITH_TSCONFIG, files: ["main.ts"] }) }, async (dir) => {
      const client = openChecker(dir);
      const projectConfig = client.projectConfig.bind(client);
      client.projectConfig = async (req) => ({ ...await projectConfig(req), options: undefined });
      const session = createFrontendSession({ tsconfigPath: join(dir, "tsconfig.json"), stdRoot: STD_ROOT },
        { fs, checker: client, cache: new InMemoryFrontendCacheStore(), workers: new InlineSerialWorkerPool(), macros: new NoopMacroRunner() });
      try {
        assert.deepEqual((await session.compile()).diagnostics.map((d) => d.code), ["TSS0003"]);
      } finally {
        await session.dispose();
      }
    });
  });

  it("no-arg session.compile() re-verifies tsconfig.json digest instead of reusing stale cachedFixedSpec", async () => {
    await withProject({
      "tsconfig.json": JSON.stringify({ extends: LITH_TSCONFIG, compilerOptions: { strict: true }, files: ["main.ts"] }),
      "main.ts": "export const x = 1;\n",
    }, async (dir) => {
      const config = join(dir, "tsconfig.json");
      const checker = openChecker(dir);
      const session = createFrontendSession({ tsconfigPath: config, stdRoot: STD_ROOT },
        { fs, checker, cache: new InMemoryFrontendCacheStore(), workers: new InlineSerialWorkerPool(), macros: new NoopMacroRunner() });
      try {
        assert.equal((await session.compile()).ok, true);
        writeFileSync(config, JSON.stringify({ extends: LITH_TSCONFIG, compilerOptions: { strict: false }, files: ["main.ts"] }));
        const second = await session.compile();
        assert.equal(second.ok, false);
        assert.deepEqual(second.diagnostics.map((d) => d.code), ["TSS0003"]);
      } finally {
        await session.dispose();
      }
    });
  });
});
