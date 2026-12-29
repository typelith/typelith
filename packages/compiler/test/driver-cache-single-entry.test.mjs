// Single-entry TIR cache reuse and projectConfigHash soundness:
// - Per-run temp config paths (`configFilePath` and options expanded under `tempConfigDir`)
//   must not bust `projectConfigHash` across consecutive single-entry `lith check <file>` runs.
// - Semantically relevant compiler options and distinct real tsconfigs must still produce distinct keys.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { createNodeCliHost } from "../../host-node/src/cli-host.mjs";
import { runCli } from "../src/driver/cli.ts";
import { buildProjectSpec, posixDirname, posixNormalize, projectConfigHash } from "../src/fe/spec/module-keys.ts";
import { defaultCompilerOptions } from "../src/fe/spec/required-options.ts";

function memoryFs(filesMap) {
  const files = new Map(Object.entries(filesMap).map(([p, t]) => [posixNormalize(p), t]));
  const dirs = new Set(["/"]);
  for (const p of files.keys()) {
    for (let d = posixDirname(p); !dirs.has(d); d = posixDirname(d)) dirs.add(d);
  }
  return {
    readFileUtf8: (p) => files.get(posixNormalize(p)),
    readFileBytes: (p) => { const text = files.get(posixNormalize(p)); return text === undefined ? undefined : new TextEncoder().encode(text); },
    fileExists: (p) => files.has(posixNormalize(p)),
    directoryExists: (p) => dirs.has(posixNormalize(p)),
    realpath: (p) => posixNormalize(p),
  };
}

const STD_FILES = {
  "/std/lib/lib.esnext.d.ts": "/// <reference path=\"./lib.es5.d.ts\" />\n",
  "/std/lib/lib.es5.d.ts": "interface Array<T> {}\n",
  "/std/lib/lith.web.d.ts": "declare function fetch(u: string): unknown;\n",
  "/std/machine-types.d.ts": "declare namespace is {}\n",
  "/std/src/index.ts": "export {};\n",
  "/std/src/lith/fs.ts": "export {};\n",
  "/std/internal-system.d.ts": "declare module \"lith:internal:system\" {}\n",
};

function hashOf({
  configFile = "/app/tsconfig.json",
  projectRoot = "/app",
  tempConfigDir,
  options = {},
  libFiles = ["/std/lib/lib.es5.d.ts", "/std/lib/lib.esnext.d.ts", "/std/lib/lith.web.d.ts"],
}) {
  const fs = memoryFs({ ...STD_FILES, "/app/hello.ts": 'console.log("hello");\n' });
  const merged = { ...defaultCompilerOptions(), ...options };
  const cfg = { configFile, fileNames: ["/app/hello.ts"], options: merged, conditions: ["lith"], errors: [], spans: {}, libFiles };
  const { spec } = buildProjectSpec(
    { tsconfigPath: configFile, projectRoot, tempConfigDir, stdRoot: "/std" },
    cfg,
    merged,
    fs,
  );
  return projectConfigHash(spec);
}

describe("projectConfigHash: temp config path invariance and option soundness", () => {
  it("ignores configFilePath and non-semantic profiling/buildinfo paths", () => {
    const bare = hashOf({ configFile: "/tmp/lith-fe-aaaaaa/tsconfig.json", options: {} });
    const run1 = hashOf({
      configFile: "/tmp/lith-fe-aaaaaa/tsconfig.json",
      options: { configFilePath: "/tmp/lith-fe-aaaaaa/tsconfig.json" },
    });
    const run2 = hashOf({
      configFile: "/tmp/lith-fe-bbbbbb/tsconfig.json",
      options: {
        configFilePath: "/tmp/lith-fe-bbbbbb/tsconfig.json",
        generateCpuProfile: "/tmp/lith-fe-bbbbbb/cpu.prof",
        generateTrace: "/tmp/lith-fe-bbbbbb/trace",
        pprofDir: "/tmp/lith-fe-bbbbbb/pprof",
        project: "/tmp/lith-fe-bbbbbb/tsconfig.json",
        tsBuildInfoFile: "/tmp/lith-fe-bbbbbb/tsconfig.tsbuildinfo",
      },
    });
    assert.equal(run1, bare);
    assert.equal(run2, run1);
  });

  it("normalizes tempConfigDir-derived path options across runs without collapsing distinct subpaths", () => {
    const temp1 = hashOf({
      configFile: "/tmp/lith-fe-111111/tsconfig.json",
      tempConfigDir: "/tmp/lith-fe-111111",
      options: {
        configFilePath: "/tmp/lith-fe-111111/tsconfig.json",
        baseUrl: "/tmp/lith-fe-111111",
        rootDir: "/tmp/lith-fe-111111/src",
        rootDirs: ["/tmp/lith-fe-111111/src", "/app/shared"],
        typeRoots: ["/tmp/lith-fe-111111/types"],
        paths: { "@/*": ["/tmp/lith-fe-111111/src/*"] },
      },
    });
    const temp2 = hashOf({
      configFile: "/tmp/lith-fe-222222/tsconfig.json",
      tempConfigDir: "/tmp/lith-fe-222222",
      options: {
        configFilePath: "/tmp/lith-fe-222222/tsconfig.json",
        baseUrl: "/tmp/lith-fe-222222",
        rootDir: "/tmp/lith-fe-222222/src",
        rootDirs: ["/tmp/lith-fe-222222/src", "/app/shared"],
        typeRoots: ["/tmp/lith-fe-222222/types"],
        paths: { "@/*": ["/tmp/lith-fe-222222/src/*"] },
      },
    });
    const differentSubpath = hashOf({
      configFile: "/tmp/lith-fe-222222/tsconfig.json",
      tempConfigDir: "/tmp/lith-fe-222222",
      options: {
        configFilePath: "/tmp/lith-fe-222222/tsconfig.json",
        baseUrl: "/tmp/lith-fe-222222",
        rootDir: "/tmp/lith-fe-222222/lib",
        rootDirs: ["/tmp/lith-fe-222222/src", "/app/shared"],
        typeRoots: ["/tmp/lith-fe-222222/types"],
        paths: { "@/*": ["/tmp/lith-fe-222222/src/*"] },
      },
    });
    assert.equal(temp2, temp1);
    assert.notEqual(differentSubpath, temp1);
  });

  it("changes key when a semantically relevant compiler option or real tsconfig path differs", () => {
    const base = hashOf({ configFile: "/app/tsconfig.a.json", options: { configFilePath: "/app/tsconfig.a.json" } });
    assert.notEqual(
      hashOf({ configFile: "/app/tsconfig.b.json", options: { configFilePath: "/app/tsconfig.b.json", noUnusedLocals: true } }),
      base,
    );
    assert.notEqual(
      hashOf({ configFile: "/app/tsconfig.b.json", options: { configFilePath: "/app/tsconfig.b.json", noPropertyAccessFromIndexSignature: true } }),
      base,
    );
    assert.notEqual(
      hashOf({ configFile: "/app/tsconfig.b.json", options: { configFilePath: "/app/tsconfig.b.json", baseUrl: "/app/src" } }),
      hashOf({ configFile: "/app/tsconfig.c.json", options: { configFilePath: "/app/tsconfig.c.json", baseUrl: "/app/lib" } }),
    );
    assert.notEqual(
      hashOf({ configFile: "/app/tsconfig.b.json", options: { configFilePath: "/app/tsconfig.b.json", rootDir: "/app/src" } }),
      hashOf({ configFile: "/app/tsconfig.c.json", options: { configFilePath: "/app/tsconfig.c.json", rootDir: "/app/lib" } }),
    );
    assert.notEqual(
      hashOf({ configFile: "/app/a/tsconfig.json", projectRoot: "/app", options: { configFilePath: "/app/a/tsconfig.json", baseUrl: "/app/a" } }),
      hashOf({ configFile: "/app/b/tsconfig.json", projectRoot: "/app", options: { configFilePath: "/app/b/tsconfig.json", baseUrl: "/app/b" } }),
    );
  });
});

function parseCacheLine(stderrText) {
  const m = /frontend cache: tir (\d+)\/(\d+), hir (\d+)\/(\d+), compiled (\d+)/.exec(stderrText);
  assert.ok(m, `missing frontend cache line in stderr:\n${stderrText}`);
  return {
    tirHits: Number(m[1]),
    totalModules: Number(m[2]),
    hirHits: Number(m[3]),
    hirTotal: Number(m[4]),
    compiled: Number(m[5]),
  };
}

describe("single-entry lith check TIR cache", () => {
  it("hits 100% of TIR entries on the second single-entry run, writes 0 new entries, and passes LITH_CACHE_VERIFY=1", async (t) => {
    const tmp = mkdtempSync(join(tmpdir(), "lith-single-entry-tir-"));
    t.after(() => rmSync(tmp, { recursive: true, force: true }));

    const proj = join(tmp, "proj");
    const cache = join(tmp, "cache");
    mkdirSync(proj, { recursive: true });
    const hello = join(proj, "hello.ts");
    writeFileSync(hello, 'console.log("hello");\n');

    const baseHost = createNodeCliHost();

    async function runCheck(verify) {
      let stderrText = "";
      let tirWrites = 0;
      let hirWrites = 0;
      const cli = {
        ...baseHost,
        env: (k) => {
          if (k === "LITH_TIMING") return "1";
          if (k === "LITH_CACHE_VERIFY") return verify ? "1" : undefined;
          return baseHost.env(k);
        },
        stderr: (s) => { stderrText += s; },
        writeFileAtomic(path, data) {
          if (path.startsWith(cache + "/")) {
            if (path.includes("/tir/")) tirWrites++;
            else if (path.includes("/hir/")) hirWrites++;
          }
          baseHost.writeFileAtomic(path, data);
        },
      };
      const code = await runCli(cli, ["check", "--jobs", "1", "--cache-dir", cache, hello]);
      return { code, stderrText, tirWrites, hirWrites };
    }

    const cold = await runCheck(false);
    assert.equal(cold.code, 0, cold.stderrText);
    const coldStats = parseCacheLine(cold.stderrText);
    assert.ok(coldStats.totalModules > 0, "expected at least one module");
    assert.equal(coldStats.tirHits, 0);
    assert.equal(cold.tirWrites, coldStats.totalModules);

    const warm = await runCheck(false);
    assert.equal(warm.code, 0, warm.stderrText);
    const warmStats = parseCacheLine(warm.stderrText);
    assert.equal(warmStats.totalModules, coldStats.totalModules);
    assert.equal(warmStats.tirHits, warmStats.totalModules, "second single-entry run must hit TIR cache for every module");
    assert.equal(warmStats.hirHits, warmStats.totalModules, "second single-entry run must hit HIR cache for every module");
    assert.equal(warmStats.compiled, 0);
    assert.equal(warm.tirWrites, 0, "second single-entry run must write 0 new TIR cache entries");
    assert.equal(warm.hirWrites, 0, "second single-entry run must write 0 new HIR cache entries");

    const verified = await runCheck(true);
    assert.equal(verified.code, 0, `LITH_CACHE_VERIFY=1 failed:\n${verified.stderrText}`);
  });

  it("misses TIR cache when a semantically relevant compiler option changes between real tsconfigs", async (t) => {
    const tmp = mkdtempSync(join(tmpdir(), "lith-tsconfig-soundness-"));
    t.after(() => rmSync(tmp, { recursive: true, force: true }));

    const proj = join(tmp, "proj");
    const cache = join(tmp, "cache");
    mkdirSync(proj, { recursive: true });
    writeFileSync(join(proj, "main.ts"), "export function f(): number { const unused = 1; return 42; }\n");

    const baseHost = createNodeCliHost();
    const tsconfigA = join(proj, "tsconfig.a.json");
    const tsconfigB = join(proj, "tsconfig.b.json");
    writeFileSync(tsconfigA, JSON.stringify({ extends: baseHost.baseTsconfig, compilerOptions: { moduleDetection: "force" }, files: ["main.ts"] }));
    writeFileSync(tsconfigB, JSON.stringify({ extends: baseHost.baseTsconfig, compilerOptions: { moduleDetection: "force", noUnusedLocals: true }, files: ["main.ts"] }));

    async function runProject(tsconfigPath) {
      let stderrText = "";
      const cli = {
        ...baseHost,
        env: (k) => (k === "LITH_TIMING" ? "1" : baseHost.env(k)),
        stderr: (s) => { stderrText += s; },
      };
      const code = await runCli(cli, ["check", "--project", tsconfigPath, "--jobs", "1", "--cache-dir", cache]);
      return { code, stderrText };
    }

    const resA = await runProject(tsconfigA);
    assert.equal(resA.code, 0, resA.stderrText);

    const resB = await runProject(tsconfigB);
    assert.notEqual(resB.code, 0, "changing noUnusedLocals must not reuse cached TIR from tsconfig.a.json");
    assert.match(resB.stderrText, /TS6133/);
  });

  it("reuses 100% TIR on single-entry check with inherited tsconfig.json, passes VERIFY, and misses when that tsconfig changes", async (t) => {
    const tmp = mkdtempSync(join(tmpdir(), "lith-single-entry-inherited-"));
    t.after(() => rmSync(tmp, { recursive: true, force: true }));

    const proj = join(tmp, "proj");
    const srcDir = join(proj, "src");
    const cache = join(tmp, "cache");
    mkdirSync(srcDir, { recursive: true });
    writeFileSync(join(proj, "package.json"), JSON.stringify({ name: "inherited-entry-demo", type: "module" }));
    writeFileSync(join(srcDir, "util.ts"), "export const x: number = 42;\n");
    const entry = join(srcDir, "main.ts");
    writeFileSync(entry, 'import { x } from "@/util.js";\nexport function run(): number { const unused = 1; return x; }\nconsole.log(run());\n');

    const baseHost = createNodeCliHost();
    const tsconfig = join(proj, "tsconfig.json");
    const writeTsconfig = (extraOptions) => {
      writeFileSync(tsconfig, JSON.stringify({
        extends: baseHost.baseTsconfig,
        compilerOptions: { baseUrl: ".", paths: { "@/*": ["src/*"] }, ...extraOptions },
        include: ["src"],
      }));
    };
    writeTsconfig({});

    async function runSingleEntry(verify) {
      let stderrText = "";
      let tirWrites = 0;
      let hirWrites = 0;
      const cli = {
        ...baseHost,
        env: (k) => {
          if (k === "LITH_TIMING") return "1";
          if (k === "LITH_CACHE_VERIFY") return verify ? "1" : undefined;
          return baseHost.env(k);
        },
        stderr: (s) => { stderrText += s; },
        writeFileAtomic(path, data) {
          if (path.startsWith(cache + "/")) {
            if (path.includes("/tir/")) tirWrites++;
            else if (path.includes("/hir/")) hirWrites++;
          }
          baseHost.writeFileAtomic(path, data);
        },
      };
      const code = await runCli(cli, ["check", "--jobs", "1", "--cache-dir", cache, entry]);
      return { code, stderrText, tirWrites, hirWrites };
    }

    const cold = await runSingleEntry(false);
    assert.equal(cold.code, 0, cold.stderrText);
    const coldStats = parseCacheLine(cold.stderrText);
    assert.ok(coldStats.totalModules >= 2);
    assert.equal(coldStats.tirHits, 0);
    assert.equal(cold.tirWrites, coldStats.totalModules);

    const warm = await runSingleEntry(false);
    assert.equal(warm.code, 0, warm.stderrText);
    const warmStats = parseCacheLine(warm.stderrText);
    assert.equal(warmStats.totalModules, coldStats.totalModules);
    assert.equal(warmStats.tirHits, warmStats.totalModules, "second single-entry run with inherited tsconfig must hit 100% TIR");
    assert.equal(warmStats.hirHits, warmStats.totalModules, "second single-entry run with inherited tsconfig must hit 100% HIR");
    assert.equal(warmStats.compiled, 0);
    assert.equal(warm.tirWrites, 0);
    assert.equal(warm.hirWrites, 0);

    const verified = await runSingleEntry(true);
    assert.equal(verified.code, 0, `LITH_CACHE_VERIFY=1 failed:\n${verified.stderrText}`);

    // Real config change in the inherited tsconfig.json must miss TIR cache on the same single-entry command.
    writeTsconfig({ noUnusedLocals: true });
    const changed = await runSingleEntry(false);
    assert.notEqual(changed.code, 0, "enabling noUnusedLocals in inherited tsconfig.json must miss cached TIR");
    assert.match(changed.stderrText, /TS6133/);
  });
});
