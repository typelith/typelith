import { it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { dumpTreeSeg, verifyHirSeg, verifyTirSeg } from "../../src/hir/index.ts";
import { LITH_TSCONFIG, compileFresh } from "./front-end.mjs";

const HERE = dirname(dirname(fileURLToPath(import.meta.url)));
const FIXTURES = join(HERE, "fixtures", "checker");
const STD_ROOT = resolve(HERE, "../../std");
async function compile(dir) {
  // Like the dev chain, the front end compiles with std in the program: a static data write (class-expr, local-class)
  // lowers to std's `@lang staticDataSet`. The dumps leave std's modules out.
  return compileFresh(dir, { stdRoot: STD_ROOT }, { stdClosure: true });
}

/** files: { "main.ts": source, ... } (the first is the entry). */
function project(files) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "lith-checker-")));
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "demo", type: "module" }));
  writeFileSync(
    join(dir, "tsconfig.json"),
    JSON.stringify({
      extends: LITH_TSCONFIG, compilerOptions: { moduleDetection: "force", lib: ["esnext", "lith.web"] },
      files: Object.keys(files),
    }),
  );
  for (const [name, source] of Object.entries(files)) writeFileSync(join(dir, name), source);
  return dir;
}

export function formatDiags(diags) {
  return diags.map((d) => `${d.code} ${d.line ?? "?"}:${d.column ?? "?"} ${d.message}`).join("\n");
}

export function verifySegments(out) {
  for (const [mod, tir] of out.tirModules) {
    const tv = verifyTirSeg(tir);
    assert.equal(tv.ok, true, `tv-verify-tir failed on ${mod}: ${JSON.stringify(tv.diagnostics)}`);
  }
  for (const [mod, hir] of out.hirModules) {
    const hv = verifyHirSeg(hir);
    assert.equal(hv.ok, true, `verifyHirSeg failed on ${mod}: ${JSON.stringify(hv.diagnostics)}`);
  }
}

export function dumps(out, which, include) {
  const segs = which === "tir" ? out.tirModules : out.hirModules;
  return [...segs]
    .filter(([mod]) => include(mod))
    .sort((a, b) => (a[0] < b[0] ? -1 : 1))
    .map(([mod, seg]) => `== ${mod}\n${dumpTreeSeg(seg)}`)
    .join("\n");
}

export async function compileVerified(files, include) {
  const dir = project(files);
  try {
    const out = await compile(dir);
    assert.equal(out.ok, true, `compile failed:\n${formatDiags(out.diagnostics ?? [])}`);
    verifySegments(out);
    const decls = [];
    for (const [mod, seg] of out.tirModules) {
      if (!mod.startsWith("demo:")) continue; // the program's own modules, not std's or the platform modules it pulls in
      for (let i = 0; i < seg.declCount; i++) decls.push(seg.getDecl(i));
    }
    return { tir: dumps(out, "tir", include), hir: dumps(out, "hir", include), mainTir: dumpTreeSeg(out.tirModules.get("demo:main.ts")), decls };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export async function compileDiags(files) {
  const dir = project(files);
  try {
    const out = await compile(dir);
    assert.equal(out.ok, false, "expected diagnostics");
    return out.diagnostics;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}


const fixture = (name) => readFileSync(join(FIXTURES, `${name}.ts`), "utf8");

export function deterministicSamples(samples, compileOk) {
  const cache = new Map();
  const compiled = async (name) => {
    if (!cache.has(name)) cache.set(name, await compileOk({ "main.ts": fixture(name) }));
    return cache.get(name);
  };

  for (const name of samples) {
    it(`${name}.ts compiles to verified HIR, deterministically`, async () => {
      const first = await compiled(name);
      const second = await compileOk({ "main.ts": fixture(name) });
      assert.equal(second.hir, first.hir, "HIR dump differs between two runs");
      assert.equal(second.tir, first.tir, "TIR dump differs between two runs");
    });
  }
  return compiled;
}
