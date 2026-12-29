// Regression tests for the fuzz-mir program generator (tools/fuzz/):
// verifies generated programs are well-typed by construction under lith's strict subset options
// (including noUncheckedIndexedAccess), preserves broad family coverage, and preserves seed 213's regex probe.
import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { assemble, generateParts } from "./gen.mjs";

const LITH = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const renderLith = (src) =>
  src
    .split("\n")
    .map((l) => {
      const i = l.indexOf(" //@node: ");
      return i < 0 ? l : l.slice(0, i);
    })
    .join("\n");

test("seeds 1..200 cover all snippet families and preserve seed 213 regex probe", () => {
  const hist = new Map();
  for (let seed = 1; seed <= 200; seed++) {
    const parts = generateParts(seed);
    assert.ok(parts.length >= 4 && parts.length <= 9, `seed ${seed} part count ${parts.length}`);
    for (const p of parts) hist.set(p.kind, (hist.get(p.kind) ?? 0) + 1);
  }
  assert.ok(hist.size >= 53, `expected >= 53 snippet families, got ${hist.size}`);
  for (const fam of ["evalorder", "sroa", "ints", "regex"]) {
    assert.ok((hist.get(fam) ?? 0) > 0, `missing snippet family ${fam}`);
  }
  const s213 = renderLith(assemble(generateParts(213)));
  assert.ok(
    s213.includes('new RegExp("(?<!\\\\d$|([\\\\s\\\\S]??[abc]{2}){1,3}\\\\w{1,3}?\\\\1?)", "giu")'),
    "seed 213 must keep its regex finding probe",
  );
});

test("seeds 1..100 and regression seeds 161, 629, 7466 type-check cleanly under strict + noUncheckedIndexedAccess", () => {
  const tsc = join(LITH, "node_modules/typescript7/bin/tsc");
  assert.ok(existsSync(tsc), `missing typescript7 tsc at ${tsc}`);
  const work = mkdtempSync(join(tmpdir(), "lith-fuzzgen-"));
  try {
    const seeds = [...Array.from({ length: 100 }, (_, i) => i + 1), 161, 629, 7466];
    const seedFiles = [];
    for (const seed of seeds) {
      const p = join(work, `s${String(seed).padStart(4, "0")}.ts`);
      writeFileSync(p, renderLith(assemble(generateParts(seed))));
      seedFiles.push(p);
    }
    const stdFiles = [
      join(LITH, "packages/std/lib.d.ts"),
      join(LITH, "packages/std/machine-types.d.ts"),
      join(LITH, "packages/std/primitives.d.ts"),
      join(LITH, "packages/std/internal-runtime.d.ts"),
    ].filter(existsSync);
    const tsconfig = {
      compilerOptions: {
        strict: true,
        exactOptionalPropertyTypes: true,
        noImplicitReturns: true,
        noImplicitOverride: true,
        useDefineForClassFields: true,
        isolatedModules: true,
        verbatimModuleSyntax: true,
        target: "ESNext",
        module: "ESNext",
        moduleResolution: "Bundler",
        moduleDetection: "force",
        noLib: true,
        types: [],
        noUncheckedIndexedAccess: true,
        useUnknownInCatchVariables: true,
        skipLibCheck: false,
        noEmit: true,
        paths: {
          "lith:reflect": [join(LITH, "packages/std/src/lith/reflect.d.ts")],
          "lith:worker": [join(LITH, "packages/std/src/lith/worker.ts")],
        },
      },
      files: [...stdFiles, ...seedFiles],
    };
    const cfg = join(work, "tsconfig.json");
    writeFileSync(cfg, JSON.stringify(tsconfig, null, 2));
    const res = spawnSync(process.execPath, [tsc, "--noEmit", "-p", cfg, "--pretty", "false"], {
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
    });
    assert.equal(res.error, undefined, `tsc spawn failed: ${res.error}`);
    const out = (res.stdout || "") + (res.stderr || "");
    const seedDiags = out.split("\n").filter((l) => /s\d{4}\.ts\(\d+,\d+\): error TS\d+:/.test(l));
    assert.deepEqual(seedDiags, [], `unexpected TS diagnostics in generated seeds:\n${seedDiags.slice(0, 20).join("\n")}`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
