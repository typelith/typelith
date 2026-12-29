// End to end against the real checker: the front-end gaps found while migrating
// std — the rank-1 rule on every written type (no ICE in tv-verify-tir), array widening at intrinsic and ordinary calls, stable owners for the type parameters of methods in named object types, `#x in o` brand checks and
// `for` initializers with several declarations. Samples compile twice in two fresh the checker processes; TIR must pass
// verifyTirSeg, HIR verifyHirSeg, and both HIR dumps must be identical. Without the binary the suite reports NOT RUN.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { OBJ_FLAG_CLASS_CTOR, OBJ_FLAG_HAS_CTORS, TypeTable, TY_OBJECT, TY_TPARAM } from "../src/hir/types/types.ts";
import { LITH_TSCONFIG, compileFresh } from "./support/front-end.mjs";
import { dumps, verifySegments } from "./support/verified.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURES = join(HERE, "fixtures", "checker");
const STD_ROOT = resolve(HERE, "../../std");
// The real std goes with the program like in the dev chain: the front end calls std's lang items for runtime operations
// (a throwaway std root is compiled without the closure).
async function compile(dir, stdRoot = STD_ROOT) {
  return compileFresh(dir, { stdRoot }, stdRoot === STD_ROOT ? { stdClosure: true } : {});
}

function writeProject(dir, files) {
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "demo", type: "module" }));
  writeFileSync(
    join(dir, "tsconfig.json"),
    JSON.stringify({ extends: LITH_TSCONFIG, compilerOptions: { moduleDetection: "force", lib: ["esnext", "lith.web"] }, files: Object.keys(files) }),
  );
  for (const [name, source] of Object.entries(files)) writeFileSync(join(dir, name), source);
}

// A throwaway root with `app/` (main.ts) and `std/` (std's lib linked in, private primitive declarations plus
// `extraIntrinsics`, and `stdFiles` as std modules listed in the project).
function makeStdRoot(mainSource, stdFiles, extraIntrinsics = "") {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "lith-checker-gaps-")));
  const std = join(root, "std");
  mkdirSync(join(std, "src"), { recursive: true });
  symlinkSync(join(STD_ROOT, "lib"), join(std, "lib"));
  writeFileSync(join(std, "internal-runtime.d.ts"), readFileSync(join(STD_ROOT, "internal-runtime.d.ts")));
  writeFileSync(join(std, "machine-types.d.ts"), readFileSync(join(STD_ROOT, "machine-types.d.ts")));
  writeFileSync(join(std, "primitives.d.ts"), readFileSync(join(STD_ROOT, "primitives.d.ts"), "utf8").replace(/}\s*$/, () => extraIntrinsics + "}\n"));
  const app = join(root, "app");
  mkdirSync(app);
  const files = { "main.ts": mainSource };
  for (const [rel, text] of Object.entries(stdFiles)) {
    writeFileSync(join(std, rel), text);
    files[join(std, rel)] = undefined;
  }
  writeFileSync(join(app, "package.json"), JSON.stringify({ name: "demo", type: "module" }));
  writeFileSync(
    join(app, "tsconfig.json"),
    JSON.stringify({ extends: LITH_TSCONFIG, compilerOptions: { moduleDetection: "force", lib: ["esnext", "lith.web"] }, files: Object.keys(files) }),
  );
  writeFileSync(join(app, "main.ts"), mainSource);
  return { root, app, std };
}

function formatDiags(diags) {
  return diags.map((d) => `${d.code} ${d.file ?? ""}:${d.line ?? "?"} ${d.message}`).join("\n");
}

function checkSegs(out) {
  assert.equal(out.ok, true, `compile failed:\n${formatDiags(out.diagnostics ?? [])}`);
  verifySegments(out);
}

function userDump(out, which) {
  return dumps(out, which, (mod) => mod.startsWith("demo:")); // the program's own modules (std / lith:* come with the std closure)
}

/** The owners of the type parameters in a segment's type table. */
function tparamOwners(seg) {
  const tt = TypeTable.fromWords(seg.typeWords, (s) => seg.strings.get(s));
  const owners = new Set();
  for (let t = 1; t <= tt.size; t++) {
    const e = tt.getType(t);
    if (e?.tag === TY_TPARAM) owners.add(e.owner);
  }
  return [...owners].sort();
}

async function compileFiles(files) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "lith-checker-gaps-")));
  writeProject(dir, files);
  try {
    return await compile(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const fixture = (name) => readFileSync(join(FIXTURES, `${name}.ts`), "utf8");

describe("real checker lithEmitTir: rank-1 rule, intrinsic arrays, generic members, brand checks, for initializers", () => {
  const cache = new Map();
  const compiled = async (name) => {
    if (!cache.has(name)) {
      const runs = [];
      for (let run = 0; run < 2; run++) {
        const out = await compileFiles({ "main.ts": fixture(name) });
        checkSegs(out);
        const owners = [...out.tirModules].filter(([mod]) => !mod.startsWith("std:")).flatMap(([, seg]) => tparamOwners(seg));
        runs.push({ tir: userDump(out, "tir"), hir: userDump(out, "hir"), owners });
      }
      assert.equal(runs[1].hir, runs[0].hir, `${name}: HIR differs between two runs`);
      cache.set(name, runs[0]);
    }
    return cache.get(name);
  };

  for (const name of ["private-brand", "for-several", "generic-members", "tagged-templates", "for-in", "subset-relaxed", "construct-sigs"]) {
    it(`${name}: TIR and HIR verify, deterministic`, async () => {
      await compiled(name);
    });
  }

  it("writes `#x in o` as HK_BINARY(in, TK_PRIVATE_NAME) and lowers it to HK_INSTANCEOF of the declaring class", async () => {
    const { tir, hir } = await compiled("private-brand");
    assert.match(tir, /HK_BINARY :t\d+ op=in \(TK_PRIVATE_NAME :t\d+ "#x" _\) \(TK_IDENT :t\d+ b\d+\("o"\)\)/);
    assert.match(tir, /HK_BINARY :t\d+ op=in \(TK_PRIVATE_NAME :t\d+ "#m" _\) \(TK_IDENT :t\d+ b\d+\("o"\)\)/);
    assert.doesNotMatch(hir, /TK_PRIVATE_NAME|op=in /);
    // both brand checks lower exactly like the written `o instanceof A` in isA
    // (HK_INSTANCEOF with the class's DefRef)
    const checks = hir.match(/HK_INSTANCEOF :t\d+ \S+ \(HK_LOCAL_GET :t\d+ b\d+\("o"\)\)/g) ?? [];
    assert.equal(checks.length, 3, hir);
    assert.equal(new Set(checks.map((c) => c.split(" ")[2])).size, 1, checks.join("\n"));
    assert.doesNotMatch(hir, /op=instanceof/);
  });

  it("writes several `for` declarations as an HK_BLOCK of TK_VAR_STMT", async () => {
    const { tir } = await compiled("for-several");
    const decl = (kind, name) => String.raw`\(TK_VAR_STMT var=${kind} \(TK_IDENT :t\d+ b\d+\("${name}"\)\)[^\n]*`;
    assert.match(tir, new RegExp(String.raw`TK_FOR \(HK_BLOCK\n\s+${decl("let", "i")}\n\s+${decl("let", "j")}\)`));
    assert.match(tir, new RegExp(String.raw`TK_FOR \(HK_BLOCK\n\s+${decl("using", "a")}\n\s+${decl("using", "b")}\)`));
  });

  it("gives the type parameters of methods in named object types the owner <declaration>.<member>", async () => {
    const { owners } = await compiled("generic-members");
    const paths = owners.map((o) => o.slice(o.indexOf("#") + 1));
    for (const p of ["Box.map", "ids.of", "ids.pair"]) assert.ok(paths.includes(p), owners.join(", "));
  });

  it("writes tagged templates as TK_TAGGED_TEMPLATE and lowers them to a call with the cached strings object", async () => {
    const { tir, hir } = await compiled("tagged-templates");
    assert.equal((tir.match(/\(TK_TAGGED_TEMPLATE /g) ?? []).length, 4, tir);
    assert.doesNotMatch(hir, /TK_TAGGED_TEMPLATE/);
    // the strings object comes from std's @lang templateObject(cooked, raw), called directly
    assert.match(hir, /import #\d+ "std:src\/text\/string\.ts#__rt_templateObject"/);
    assert.equal((hir.match(/HK_GLOBAL_SET :t\d+ decl#\d+\("\$tpl\$\d+"\) \(HK_CALL_DIRECT :t\d+ target=\d+ \(HK_ARRAY_LIT /g) ?? []).length, 4, hir);
    // cooked "x<newline>y" and raw "x\\ny" (the dump escapes both)
    assert.match(hir, /\(HK_LIT_STR :t\d+ "x\\ny"\)\) \(HK_ARRAY_LIT :t\d+\n\s+\(HK_LIT_STR :t\d+ "x\\\\ny"\)/);
  });

  it("writes for..in as the thin TK_FOR_IN and t4 desugars it over std's @lang forInKeys", async () => {
    const { tir, hir } = await compiled("for-in");
    // the checker does not look std's language items up: no std import in the user's TIR
    assert.doesNotMatch(tir, /std:src\/values\/object\.ts/);
    assert.equal((tir.match(/\(TK_FOR_IN /g) ?? []).length, 7, tir); // keysOf's loop is dumped twice (decl body, root)
    assert.doesNotMatch(tir, /\(TK_FOR_OF /);
    assert.match(tir, /TK_LABELED/);
    assert.doesNotMatch(hir, /TK_FOR_IN|TK_FOR_OF/);
    // t4 calls the key-array lang items directly; a loop over an object asks whether the key is still there
    assert.match(hir, /import #\d+ "std:src\/values\/object\.ts#__rt_forInKeys"/);
    assert.match(hir, /import #\d+ "std:src\/values\/object\.ts#__rt_forInHas"/);
  });

  it("accepts the relaxed subset rules: bare T to unknown, local expandos, method metadata, this-free literal methods", async () => {
    const { tir } = await compiled("subset-relaxed");
    // name and length come from the function that is there (a subclass may have another), not from the declaration
    assert.match(tir, /HK_PROP :t\d+ "name" \(HK_PROP :t\d+ "who"/);
  });

  it("rejects an inferred type argument outside the model for a generic with a body", async () => {
    const out = await compileFiles({
      // an optional slot followed by rest is outside the tuple model (inferred bigint literals are in the model)
      "main.ts": "function id<T>(x: T): T { return x; }\nconst b = [1].map((x) => x + 1);\nconst t: [number?, ...string[]] = [];\nconsole.log(id(t), b.length);\n",
    });
    assert.equal(out.ok, false);
    const d = out.diagnostics.filter((x) => /inferred type argument/.test(x.message));
    assert.deepEqual(d.map((x) => x.line), [4], formatDiags(out.diagnostics));
  });

  it("accepts dynamic overload admission using the selected call-site signature", async () => {
    const out = await compileFiles({ "main.ts": `
      type Overloaded = { (x: number): number; (x: string): string };
      function known(x: number): number;
      function known(x: string): string;
      function known(x: number | string): number | string { return x; }
      const staticallyKnown: Overloaded = known;
      const single = (() => "s") as unknown as () => number;
      const dynamic = known as unknown as Overloaded;
      const higherOrder = (() => known) as unknown as () => Overloaded;
      console.log(staticallyKnown(1), single(), dynamic(1));
    ` });
    assert.equal(out.ok, true, formatDiags(out.diagnostics));
  });

  it("says what is not supported in the words of the source", async () => {
    const out = await compileFiles({
      "main.ts": [
        "type Pick1<T> = T extends string ? number : boolean;",
        "function a<T>(x: T, y: Pick1<T>): void { console.log(x, y); }",
        "function c(x: [...string[], number]): void { console.log(x); }",
        "function d(x: Record<number, string>): void { console.log(x); }",
        "function e(): void { debugger; }",
        "console.log(a, c, d, e);",
        "",
      ].join("\n"),
    });
    const found = out.diagnostics.filter((d) => d.code === "TSS8001");
    for (const line of [2, 3, 4, 5]) assert.ok(found.some((d) => d.line === line), formatDiags(out.diagnostics));
    for (const { message } of found) {
      assert.doesNotMatch(message, /lithEmitTir|milestone|Lean|type model|\bKind[A-Z]|declaration key|\[[a-z]+-[a-z-]+\]|\bD-?\d+/, message);
      assert.doesNotMatch(message, /[^\x20-\x7e\u2026]/, message);
    }

    const conditional = await compileFiles({
      "main.ts": [
        "class Parent { check(): this extends { tag: string } ? string : number { throw new Error(); } }",
        'class Child extends Parent { tag = ""; }',
        "",
      ].join("\n"),
    });
    assert.ok(
      conditional.diagnostics.some((d) => d.code === "TSS1028" && d.line === 1 && /conditional types/.test(d.message)),
      formatDiags(conditional.diagnostics),
    );
  });

  it("rejects a generic signature inside a parameter, element or generic result (rank-2) with TSS8001", async () => {
    // (a): a first-order generic function value may be a result (lines 2 and 4), instantiated at each call.
    const out = await compileFiles({
      "main.ts": [
        "function apply(g: <T>(x: T) => T): number { return g(1); }",
        "function make(): <T>(x: T) => T { return (x) => x; }",
        "const xs: (<T>(x: T) => T)[] = [];",
        "const snap = AsyncLocalStorage.snapshot();",
        "function nested(): <T>(g: <U>(u: U) => U) => T { throw new Error(); }",
        "console.log(apply((x) => x), make()(2), xs.length, snap(() => 1), nested);",
        "",
      ].join("\n"),
    });
    assert.equal(out.ok, false, "expected diagnostics");
    const lines = new Set(out.diagnostics.filter((d) => d.code === "TSS8001" && /the generic function <.* stands inside/.test(d.message)).map((d) => d.line));
    for (const line of [1, 3, 5]) assert.ok(lines.has(line), formatDiags(out.diagnostics));
    for (const line of [2, 4]) assert.ok(!lines.has(line), formatDiags(out.diagnostics));
    assert.deepEqual(out.diagnostics.filter((d) => d.code !== "TSS8001"), [], formatDiags(out.diagnostics));
  });

  it("accepts array widening for intrinsics and ordinary std functions", async () => {
    const probe = [
      'import { arr, probeGen } from "lith:internal:core"; ' + "function widen(a: unknown[]): number { return arr.len(a); }",
      "export function put(xs: number[], ys: string[], v: number): number {",
      "  arr.push(xs, v);",
      "  arr.set(xs, 0, v);",
      "  arr.copy(xs, 0, ys, 0, 1);",
      "  probeGen.push(ys, \"s\");",
      "  return arr.len(xs) + probeGen.id(v);",
      "}",
      "export function widened(xs: number[]): number { return widen(xs); }",
      "",
    ].join("\n");
    const generic = "\nexport const probeGen: { id<T>(x: T): T; push<T>(a: T[], v: T): void };\n";
    const { root, app } = makeStdRoot('console.log("x");\n', { "src/probe.ts": probe }, generic);
    try {
      const ok = await compile(app, join(root, "std"));
      checkSegs(ok);
      // the generic intrinsic members' type parameters are owned by std:primitives.d.ts#probeGen.<member>
      const owners = tparamOwners(ok.tirModules.get("std:src/probe.ts"));
      assert.ok(owners.includes("std:primitives.d.ts#probeGen.id") && owners.includes("std:primitives.d.ts#probeGen.push"), owners.join(", "));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("writes new (...) => T and typeof C as TY_OBJECT construct signatures and lowers `new k(...)` to a call of the @new factory closure", async () => {
    const { hir } = await compiled("construct-sigs");
    const out = await compileFiles({ "main.ts": fixture("construct-sigs") });
    checkSegs(out);
    const seg = out.hirModules.get("demo:main.ts");
    const tt = TypeTable.fromWords(seg.typeWords, (s) => seg.strings.get(s));
    const ctorTypes = [];
    for (let t = 1; t <= tt.size; t++) {
      const e = tt.getType(t);
      if (e?.tag === TY_OBJECT && e.constructSignatures.length > 0) ctorTypes.push(e);
    }
    // `new (n: number) => Shape`, `new () => Plugin` and typeof Sq / Disk / Counter / Plugin / Loud
    const classCtors = ctorTypes.filter((e) => (e.flags & OBJ_FLAG_CLASS_CTOR) !== 0);
    assert.ok(ctorTypes.every((e) => (e.flags & OBJ_FLAG_HAS_CTORS) !== 0 && e.callSignatures.length === 0));
    assert.ok(classCtors.length >= 5, JSON.stringify(ctorTypes));
    assert.ok(ctorTypes.length - classCtors.length >= 2, JSON.stringify(ctorTypes));
    // typeof Counter: one construct signature (start: number), statics not expanded into members
    assert.ok(classCtors.some((e) => e.members.length === 0 && e.constructSignatures[0].params.map((p) => p.name).join() === "start"));
    // `new k(n)`, `new ctor()`, `new counterClass(4)` and `new (pick(...))(n)`: closure calls, never a direct construction
    assert.match(hir, /decl #\d+ "build"[^]*?HK_RETURN \(HK_CALL_CLOSURE :t\d+ \(HK_LOCAL_GET :t\d+ b\d+\("k"\)\)/);
    assert.match(hir, /HK_CALL_CLOSURE :t\d+ \(HK_LOCAL_GET :t\d+ b\d+\("ctor"\)\)\)/);
    assert.match(hir, /HK_CALL_CLOSURE :t\d+ \(HK_LOCAL_GET :t\d+ b\d+\("counterClass"\)\) \(HK_LIT_NUM/);
    assert.equal((hir.match(/HK_CALL_CLOSURE :t\d+ \(HK_CALL_DIRECT :t\d+ target=\d+ \(HK_LIT_BOOL/g) ?? []).length, 2, hir);
    // class values are the @new factory closures; a static call through the value stays a method call on it
    for (const c of ["Sq", "Disk", "Plugin", "Loud", "Counter"]) assert.match(hir, new RegExp(`HK_CLOSURE :t\\d+ decl#\\d+\\("${c}\\.@new"\\)`));
    // N10d: static method value is read before its arguments, preserving the class receiver.
    assert.match(hir, /HK_LET var=const b\d+\("\$t5_gRecv\d+"\) \(HK_LOCAL_GET :t\d+ b\d+\("counterClass"\)\)/);
    // The value goes through the receiver-aware read (an own data property of the class value can replace it, c15-sys2):
    // `@lang shadowRead(recv, "bump", recv.bump)`.
    assert.match(hir, /HK_LET var=const b\d+\("\$t5_gFn\d+"\) \(HK_CALL_DIRECT :t\d+ target=\d+ \(HK_LOCAL_GET :t\d+ b(\d+)\("\$t5_gRecv\d+"\)\) \(HK_LIT_STR :t\d+ "bump"\) \(HK_PROP :t\d+ "bump" \(HK_LOCAL_GET :t\d+ b\1\("\$t5_gRecv\d+"\)\)\)\)/);
  });
});
