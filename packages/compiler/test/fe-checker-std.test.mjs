// The real checker: std-internal machine types and scalar imports and
// object literals with `this` methods or accessors (literal classes). Without the binary the suite reports NOT RUN as a skipped test.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { IN_IS_STRING, IN_STR_LEN, INTRINSICS } from "../src/hir/intrinsics/registry-defs.ts";
import { registryIntrinsicId } from "../src/fe/shared/registry.ts";
import { dumpTreeSeg, verifyHirSeg } from "../src/hir/index.ts";
import { DECL_FLAG_ANONYMOUS, DECL_FLAG_LITERAL } from "../src/hir/tree/segment.ts";
import { LITH_TSCONFIG, compileFresh } from "./support/front-end.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURES = join(HERE, "fixtures", "checker");
const STD_ROOT = resolve(HERE, "../../std");
async function compile(projectDir, stdRoot = STD_ROOT) {
  // the real std goes with the program like in the dev chain (the front end calls its lang items); a throwaway
  // std root is compiled without the closure
  return compileFresh(projectDir, { stdRoot }, stdRoot === STD_ROOT ? { stdClosure: true } : {});
}

// A throwaway root with `app/` (the project: main.ts plus `extraFiles`) and `std/` (std's lib directory linked in,
// checked-in declarations copied from std).
function makeRoot(mainSource, stdFiles = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "lith-checker-std-")));
  const std = join(root, "std");
  mkdirSync(join(std, "src"), { recursive: true });
  symlinkSync(join(STD_ROOT, "lib"), join(std, "lib"));
  writeFileSync(join(std, "internal-runtime.d.ts"), readFileSync(join(STD_ROOT, "internal-runtime.d.ts")));
  writeFileSync(join(std, "machine-types.d.ts"), readFileSync(join(STD_ROOT, "machine-types.d.ts")));
  writeFileSync(join(std, "primitives.d.ts"), readFileSync(join(STD_ROOT, "primitives.d.ts"), "utf8"));
  const files = ["main.ts"];
  for (const [rel, text] of Object.entries(stdFiles)) {
    mkdirSync(dirname(join(std, rel)), { recursive: true });
    writeFileSync(join(std, rel), text);
    files.push(join(std, rel));
  }
  const app = join(root, "app");
  mkdirSync(app);
  writeFileSync(join(app, "package.json"), JSON.stringify({ name: "demo", type: "module" }));
  writeFileSync(
    join(app, "tsconfig.json"),
    JSON.stringify({ extends: LITH_TSCONFIG, compilerOptions: { moduleDetection: "force", lib: ["esnext", "lith.web"] }, files }),
  );
  writeFileSync(join(app, "main.ts"), mainSource);
  return { root, app, std };
}

function formatDiags(diags) {
  return diags.map((d) => `${d.code} ${d.file ?? ""}:${d.line ?? "?"} ${d.message}`).join("\n");
}

describe("real checker: std-internal globals and object-literal receivers", () => {
  it("keeps the members that a std class marks as internal under a key of their own", async () => {
    const box = 'import { internal } from "lith:internal:core";\n@internal export class Box { __n: number = 1; @internal __get(): number { return this.__n; } @internal static __of(b: Box): number { const { __n } = b; return __n; } }\n'
      + "export class Lid { @internal __n: number = 2; open: number = 3; }\nexport class Open { __n: number = 4; }\n";
    const compileWith = async (line) => {
      const { root, app } = makeRoot('console.log("x");\n', { "src/probe.ts": box + `export function probe(b: Box, l: Lid, o: Open): unknown { return ${line}; }\n` });
      try { return await compile(app, join(root, "std")); } finally { rmSync(root, { recursive: true }); }
    };
    const messages = async (line) => formatDiags((await compileWith(line)).diagnostics);
    assert.equal(await messages("[b.__n, b.__get(), Box.__of(b), b?.__n, (b as Box | Lid).__n, o.__n, (l as { open: number }).open]"), "");
    assert.match(await messages("(b as Box | Open).__n"), /the member __n, which is @internal in one type of the union and not in another/);
    assert.match(await messages("(b as { __n: number }).__n"), /an assertion to a type whose member __n is not @internal as it is in the value/);
  });
  it("refuses a property name of a program that is a key of the compiler", async () => {
    const lines = {
      read: 'export const x = (new Map() as unknown as Record<string, unknown>)["@\\x02table"];',
      write: '(new Map() as unknown as Record<string, unknown>)["@\\x02table"] = 1;',
      optional: 'export const x = (new Map() as unknown as Record<string, unknown> | undefined)?.["@\\x02table"];',
      pattern: 'export const { "@\\x02table": x } = new Map() as unknown as Record<string, unknown>;',
      literal: 'export const x = { "@\\x02x": 1 };',
      computed: 'export const x = { ["@\\x01iterator"]: 1 };',
      field: 'export class X { "@\\x02f" = 1; }',
      method: 'export class X { "@\\x01toPrimitive"(): number { return 1; } }',
    };
    for (const [name, line] of Object.entries(lines)) {
      const { root, app } = makeRoot(line + "\n");
      try {
        const { diagnostics } = await compile(app);
        assert.ok(diagnostics.some((d) => d.code === "TSS8001" && /the property key "@\\u000[12]\w+", whose first two characters mark keys of the compiler, is not supported/.test(d.message)), `${name}: ${formatDiags(diagnostics)}`);
      } finally { rmSync(root, { recursive: true }); }
    }
  });
  it("binds std's private imports to their declaration keys and HIR intrinsics", async () => {
    const probe = 'import { is, str, meta } from "lith:internal:core";\n' + "export function kind(x: unknown): number { return is.string(x) ? str.len(x as string) : meta.stdBrand(x); }\n";
    const { root, app } = makeRoot('console.log("x");\n', { "src/probe.ts": probe });
    try {
      const out = await compile(app, join(root, "std"));
      assert.equal(out.ok, true, `compile failed:\n${formatDiags(out.diagnostics ?? [])}`);
      const hir = out.hirModules.get("std:src/probe.ts");
      assert.ok(hir !== undefined, [...out.hirModules.keys()].join(","));
      assert.equal(verifyHirSeg(hir).ok, true);
      const imports = [];
      for (let i = 0; i < hir.importCount; i++) imports.push(hir.getImport(i).defKey);
      assert.deepEqual(imports.sort(), ["std:primitives.d.ts#is", "std:primitives.d.ts#meta", "std:primitives.d.ts#str"]);
      const dump = dumpTreeSeg(hir);
      assert.match(dump, new RegExp(`HK_INTRINSIC[^\\n]*target=${registryIntrinsicId(IN_IS_STRING)}\\b`)); // is.string -> INTR_IS_STRING
      assert.match(dump, new RegExp(`HK_INTRINSIC[^\\n]*target=${registryIntrinsicId(IN_STR_LEN)}\\b`)); // str.len -> INTR_STRING_LEN
      // every other registry entry is an intrinsic too: INTR_REGISTRY_BASE + its IN_* (registry.ts)
      const stdBrand = INTRINSICS.findIndex((def) => def.name === "meta.stdBrand");
      assert.notEqual(stdBrand, -1);
      assert.match(dump, new RegExp(`HK_INTRINSIC[^\\n]*target=${registryIntrinsicId(stdBrand)}\\b`));
      assert.doesNotMatch(dump, /HK_CALL_METHOD/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("accepts lib class aliases only in real std sources", async () => {
    const { root, app, std } = makeRoot('console.log("ok");', {
      "src/bridge.ts": `
        export class BytesImpl { #storage: number = 0; }
        export { BytesImpl as __lib_Uint8Array };
      `,
      "src/lith/fs.ts": `
        import { BytesImpl } from "../bridge.js";
        export { BytesImpl };
        export function fromImpl(value: BytesImpl): Uint8Array { return value; }
        export function fromLib(value: Uint8Array): BytesImpl | null { return value; }
      `,
    });
    try {
      const config = join(app, "tsconfig.json");
      const parsed = JSON.parse(readFileSync(config, "utf8"));
      parsed.compilerOptions.lib.push("lith");
      writeFileSync(config, JSON.stringify(parsed));
      rmSync(join(std, "lib"));
      cpSync(join(STD_ROOT, "lib"), join(std, "lib"), { recursive: true });
      const trusted = await compile(app, std);
      assert.equal(trusted.ok, true, formatDiags(trusted.diagnostics ?? []));

      writeFileSync(join(app, "main.ts"), `
        import { BytesImpl } from "lith:fs";
        export function fromImpl(value: BytesImpl): Uint8Array { return value; }
      `);
      const untrusted = await compile(app, std);
      assert.equal(untrusted.ok, false);
      assert.ok(untrusted.diagnostics.some(d => d.code === "TS2740" && d.file.endsWith("/main.ts")),
        formatDiags(untrusted.diagnostics));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  // HIR of one fixture, compiled twice (the dumps must agree), plus the literal keys of its literal classes.
  async function compileFixture(name) {
    const { root, app } = makeRoot(readFileSync(join(FIXTURES, name), "utf8"));
    try {
      const dumps = [];
      let literalKeys;
      for (let run = 0; run < 2; run++) {
        const out = await compile(app);
        assert.equal(out.ok, true, `compile failed:\n${formatDiags(out.diagnostics ?? [])}`);
        const hir = out.hirModules.get("demo:main.ts");
        assert.equal(verifyHirSeg(hir).ok, true);
        dumps.push(dumpTreeSeg(hir));
        literalKeys = new Map(out.program.classes.allClasses().filter((c) => (c.flags & DECL_FLAG_LITERAL) !== 0 && c.defKey.startsWith("demo:"))
          .map((c) => [c.defKey.slice(c.defKey.indexOf("#") + 1), c.literalKeys.join(",")]));
      }
      assert.equal(dumps[1], dumps[0], "HIR differs between two runs");
      return { dump: dumps[0], literalKeys };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }

  it("lowers object literals with `this` methods or accessors to literal classes (obj-self.ts)", async () => {
    const { dump, literalKeys } = await compileFixture("obj-self.ts");
    // three literals use `this` (account, make's literal, the nested one in inner()); each is a final class built by
    // its constructor, and every HK_THIS left is a class receiver typed as that class
    assert.deepEqual([...literalKeys.entries()], [
      ["$local.$obj", "balance,deposit,doubled,reset,later,plain"],
      ["make.$obj", "n,next,inner"],
      ["make.$obj.inner.$obj", "k,get"],
    ]);
    assert.doesNotMatch(dump, /\$self|HK_BOX/); // no receiver capture, no box: the instance is the receiver
    assert.match(dump, /\(decl #\d+ "\$local\.\$obj\.deposit" kind=5 :t\d+ flags=4096\n/);
    assert.match(dump, /\(decl #\d+ "\$local\.\$obj\.get\$doubled" kind=7 /);
    assert.match(dump, /HK_LET var=const b\d+\("account"\) \(HK_NEW_DIRECT :t\d+ target=\d+ \(HK_LIT_NUM :t\d+ 10\) \(HK_CLOSURE /);
    // `plain` does not use `this`: a closure field; an arrow inside a method captures the method's receiver
    assert.match(dump, /\(decl #\d+ "\$local\.\$obj\.plain" kind=9 /);
    // the arrow has no declaration by the checker: its synthesized one is anonymous (DECL_FLAG_ANONYMOUS)
    assert.match(dump, new RegExp(String.raw`"\$local\.\$obj\.later\.\$arrow\d+" kind=1 :t\d+ flags=${DECL_FLAG_ANONYMOUS}\n\s+\(HK_BLOCK\n\s+\(HK_RETURN \(HK_PROP :t\d+ "balance" \(HK_CAPTURE_GET `));
    assert.match(dump, /\(HK_LET var=const b\d+\("o"\) \(HK_NEW_DIRECT /);
  });

  it("carries captured locals in the instance and records the literal's key order (obj-class.ts)", async () => {
    const { dump, literalKeys } = await compileFixture("obj-class.ts");
    // All enumerable rows participate in copying, including the symbol-keyed generator.
    // Hidden capture fields remain absent.
    assert.deepEqual([...literalKeys.entries()], [
      ["circle.$obj", "area,scale,describe"],
      ["counter.$obj", "step,inc,reset,by,view"],
      ["$local.$obj", "label,value"],
      ["$local.$obj$2", "1,2,b,a,m,@\x01iterator"],
      ["selfRef.$obj", "n,twice"],
    ]);
    // captures are hidden fields t6-closures adds: a never-written one holds the value, a written / TDZ one the
    // outer binding's box (shared with the closure field `scale` that writes r, one allocation)
    assert.match(dump, /\(decl #\d+ "circle\.\$obj\.\$cap\$name" kind=9 :t\d+ flags=8\)/);
    assert.match(dump, /\(HK_PROP :t\d+ "\$cap\$name" \(HK_THIS :t\d+\)\)/);
    assert.match(dump, /\(decl #\d+ "circle\.\$obj\.\$box\$r" kind=9 :t\d+ flags=8\)/);
    assert.match(dump, /\(decl #\d+ "counter\.\$obj\.\$box\$count" kind=9 :t\d+ flags=8\)/);
    assert.match(dump, /HK_BOX_SET :t\d+ \(HK_PROP :t\d+ "\$box\$count" \(HK_THIS :t\d+\)\)/);
    assert.doesNotMatch(dump, /\$get\$|\$set\$count/);
    // the construction fills the hidden fields: the box of r where the literal stands
    assert.match(dump, /HK_PROP_SET :t\d+ prop="\$box\$r" \(HK_LOCAL_GET :t\d+ b\d+\("\$lit\d+"\)\) \(HK_LOCAL_GET :t\d+ b\d+\("r\$box"\)\)/);
    // the literal reads its own binding before it is initialized: a Value box, read through std's @lang tdzGet(v, name)
    assert.match(dump, /\(HK_CALL_DIRECT :t\d+ target=\d+ \(HK_BOX_GET :t\d+ \(HK_PROP :t\d+ "\$box\$me" \(HK_THIS :t\d+\)\)\) \(HK_LIT_STR :t\d+ "me"\)\)/);
    // the generator method keyed by Symbol.iterator is a class method; `scale` (no `this`) stays a closure field
    assert.match(dump, /\(decl #\d+ "\$local\.\$obj\$2\.@\\x01iterator" kind=5 :t\d+ flags=5120\n/);
    assert.match(dump, /\(decl #\d+ "circle\.\$obj\.scale" kind=9 /);
    // no class member body captures: method bodies are only ever reached through the instance
    for (const m of dump.matchAll(/\(decl #\d+ "[^"]*\$obj[^"]*" kind=[5678] [^\n]*\n((?:\s{6,}[^\n]*\n)*)/g)) {
      assert.doesNotMatch(m[1], /HK_CAPTURE_GET/, m[0]);
    }
  });

  it("rejects a user import of the machine scalars in lith:internal:core with TSS1038", async () => {
    const { root, app } = makeRoot('import { f64 } from "lith:internal:core";\nconsole.log(f64.ceil(1));\n');
    try {
      const out = await compile(app, join(root, "std"));
      assert.equal(out.ok, false);
      assert.ok(out.diagnostics.some((d) => d.code === "TSS1038"), formatDiags(out.diagnostics));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("reports unknown names for unimported private std functions", async () => {
    const { root, app } = makeRoot('const n: number = 3;\nconsole.log(is.number(n), num.toInt32(n), f64.toInt32(n));\n');
    try {
      const out = await compile(app, join(root, "std"));
      assert.equal(out.ok, false);
      // is and the retired num are absent. The global f64 type has no value binding.
      assert.deepEqual(out.diagnostics.map((d) => d.code + ":" + d.line).sort(), ["TS2304:2", "TS2304:2", "TS2693:2"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
