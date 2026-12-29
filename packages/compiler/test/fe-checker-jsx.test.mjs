// End-to-end against the real checker: with `jsx: react-jsx` + `jsxImportSource`, .tsx elements reach
// TIR as typed TK_JSX_ELEM / TK_JSX_FRAG / TK_JSX_ATTR / TK_JSX_SPREAD nodes carrying the implicit jsx-runtime `jsx`
// export DefRef, pass verifyTirSeg, and can be read and rewritten via createTirMacroCtx. Without the binary: NOT RUN.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempDisposableSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  DEFAULT_LIB_FILES,
  buildProjectSpec,
  defaultCompilerOptions,
  stdRootsOf,
} from "../src/fe/index.ts";
import { asExpansionId, asNodeId, makeDefKey, makeModuleKey } from "../src/hir/ids.ts";
import { createTirMacroCtx } from "../src/hir/macro/macro-api.ts";
import { readCallRecvMember } from "../src/hir/tree/ops.ts";
import {
  HK_LIT_STR,
  TK_JSX_ATTR,
  TK_JSX_ELEM,
  TK_JSX_FRAG,
  TK_JSX_SPREAD,
  TK_SPREAD,
} from "../src/hir/schema.ts";
import { WorkSeg } from "../src/hir/tree/segment.ts";
import { verifyTirSeg } from "../src/hir/verify/verify.ts";
import { compactWorkSeg } from "../src/hir/wire/wire.ts";
import { createNodeReadonlyFs } from "../../host-node/src/frontend-host.mjs";
import { openChecker } from "../../../tools/lib/checker.mjs";
import { LITH_TSCONFIG } from "./support/front-end.mjs";

const STD_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../std");
const RUNTIME = `
export type Child = string | number | View;
export class View { constructor(readonly tag: string, readonly n: number) {} }
export function jsx<P>(type: string | ((props: P) => View), props: P): View { return new View(typeof type === "string" ? type : "fn", 0); }
export function Fragment(props: { children?: Child }): View { return new View("frag", 0); }
export type { JSX } from "./jsx-types.js";
`;

const TYPES = `
import type { Child, View } from "./jsx-runtime.js";
export declare namespace JSX {
  type Element = View;
  interface ElementChildrenAttribute { children: {}; }
  interface IntrinsicElements { box: { id?: string; hidden?: boolean; children?: Child | Child[] }; }
}
`;

const MAIN = `
import type { Child, View } from "./rt/jsx-runtime.js";
function Card(props: { title: string; children?: Child | Child[] }): View { return <box id={props.title} />; }
const extra = { hidden: true };
const items = [<box />, <box />];
export const tree = <Card title="a &amp; b">
  text &lt;one&gt;
  {<box id="x" {...extra} hidden />}
  <>{...items}</>
</Card>;
console.log(tree.tag);
`;

async function emitMainJsxTir() {
  using tmp = mkdtempDisposableSync(join(tmpdir(), "lith-jsx-"));
  const dir = realpathSync(tmp.path);
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "demo", type: "module" }));
  writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({
    extends: LITH_TSCONFIG,
    compilerOptions: { moduleDetection: "force", lib: ["esnext", "lith.web"], jsx: "react-jsx", jsxImportSource: "./rt" },
    files: ["main.tsx"],
  }));
  mkdirSync(join(dir, "rt"));
  writeFileSync(join(dir, "rt/jsx-runtime.ts"), RUNTIME);
  writeFileSync(join(dir, "rt/jsx-types.d.ts"), TYPES);
  writeFileSync(join(dir, "main.tsx"), MAIN);

  const fs = createNodeReadonlyFs();
  const client = openChecker(dir);
  try {
    const tsconfigPath = join(dir, "tsconfig.json");
    const config = await client.projectConfig({
      tsconfigPath,
      libDir: stdRootsOf(STD_ROOT, fs).stdLibDir,
      defaultLibs: DEFAULT_LIB_FILES,
    });
    const built = buildProjectSpec({ tsconfigPath, stdRoot: STD_ROOT }, config, config.options ?? defaultCompilerOptions(), fs);
    const snapshot = await client.syncSnapshot(built.spec);
    const mainFile = join(dir, "main.tsx");
    const rtFile = join(dir, "rt/jsx-runtime.ts");
    const moduleKeys = {
      [mainFile]: makeModuleKey("demo", "main.tsx"),
      [rtFile]: makeModuleKey("demo", "rt/jsx-runtime.ts"),
    };
    const [res] = await client.emitModulesTir({
      snapshot,
      project: client.currentProject,
      moduleKeys,
      stdRoot: STD_ROOT,
      modules: [{ file: mainFile, moduleKey: moduleKeys[mainFile], role: "user", allowTopLevelAwait: true }],
    });
    return res;
  } finally {
    await client.close();
  }
}

const JSX_DEF = makeDefKey(makeModuleKey("demo", "rt/jsx-runtime.ts"), "jsx");

describe("real checker lithEmitTir: JSX emits typed TK_JSX_*", () => {
  it("emits TK_JSX_ELEM / TK_JSX_FRAG / TK_JSX_ATTR / TK_JSX_SPREAD with jsx factory DefRef and macro-api reads & rewrites them", async () => {
    const res = await emitMainJsxTir();
    assert.equal(res.ok, true, JSON.stringify(res.ok ? [] : res.diagnostics));
    const tir = res.tirSeg;
    assert.equal(tir.hasMacroCalls, true);

    const v0 = verifyTirSeg(tir, { typeTable: tir.types });
    assert.equal(v0.ok, true, JSON.stringify(v0.diagnostics));

    const work = WorkSeg.fromTir(tir);
    const jsxNodes = [];
    for (let id = 1; id < work.nodeCount; id++) {
      const nid = asNodeId(id);
      const k = work.kindOf(nid);
      if (k === TK_JSX_ELEM || k === TK_JSX_FRAG) {
        const factoryRef = k === TK_JSX_ELEM ? readCallRecvMember(work, nid) : work.slotA(nid);
        assert.equal(work.resolveDefKey(factoryRef), JSX_DEF);
        jsxNodes.push(nid);
      }
    }
    assert.equal(jsxNodes.length, 6);

    // Bottom-up rewrite using createTirMacroCtx + readJsxElement / readJsxChildren / readJsxAttr / readJsxSpread
    const seen = [];
    let exp = 1;
    const strTy = work.types.internString();
    // Visit children before parents (post-order by descending id or recursive walk)
    const describeNode = (r, id) => {
      if (r.is(id, TK_JSX_ELEM)) {
        const el = r.readJsxElement(id);
        const tag = r.is(el.tag, HK_LIT_STR) ? r.readStr(el.tag) : `<${r.kindOf(el.tag)}>`;
        const attrs = el.attrs.map((a) => {
          if (r.is(a, TK_JSX_ATTR)) {
            const av = r.readJsxAttr(a);
            const valStr = av.value === 0 ? "" : r.is(av.value, HK_LIT_STR) ? `=${JSON.stringify(r.readStr(av.value))}` : "=";
            return `${av.name}${valStr}`;
          }
          if (r.is(a, TK_JSX_SPREAD)) {
            assert.ok(r.readJsxSpread(a) > 0);
            return "...";
          }
          return "?";
        });
        const kids = el.children.map((c) =>
          r.is(c, HK_LIT_STR) ? JSON.stringify(r.readStr(c)) : r.is(c, TK_SPREAD) ? "spread" : r.is(c, TK_JSX_ELEM) || r.is(c, TK_JSX_FRAG) ? "jsx" : "expr",
        );
        return `${tag}(${attrs.join(",")})[${kids.join(",")}]`;
      }
      return `frag[${r.readJsxChildren(id).length}]`;
    };

    for (const nid of jsxNodes) {
      const ctx = createTirMacroCtx({ work, site: nid, expansionId: asExpansionId(exp++), typeTable: work.types });
      seen.push(describeNode(ctx.reader, ctx.site));
    }
    const card = seen.filter((x) => x.startsWith("<5>"));
    assert.equal(card.length, 1, JSON.stringify(seen));
    assert.equal(card[0], `<5>(title="a & b")["text <one>",jsx,jsx]`);
    assert.deepEqual(
      seen.filter((x) => !x.startsWith("<5>")).sort(),
      [`box()[]`, `box()[]`, `box(id="x",...,hidden)[]`, `box(id=)[]`, `frag[1]`],
    );

    // Verify editor.jsxElem builds a valid TK_JSX_ELEM carrying the module's jsx factory DefRef (for iterative expansion)
    const firstJsx = jsxNodes.find((n) => work.kindOf(n) === TK_JSX_ELEM);
    {
      const ctx = createTirMacroCtx({ work, site: firstJsx, expansionId: asExpansionId(exp++), typeTable: work.types });
      const rebuilt = ctx.editor.jsxElem(
        ctx.types.typeOfNode(firstJsx),
        ctx.editor.litStr(strTy, "box"),
        [],
        [ctx.editor.litStr(strTy, "inner")],
      );
      assert.equal(work.kindOf(rebuilt), TK_JSX_ELEM);
      assert.equal(work.resolveDefKey(readCallRecvMember(work, rebuilt)), JSX_DEF);
      assert.equal(ctx.reader.readJsxElement(rebuilt).children.length, 1);
      work.freeNode(rebuilt);
    }

    // Replace all JSX nodes (reverse order so outer nodes don't free inner before visit), compact, and verify clean TIR
    for (const nid of jsxNodes.slice().reverse()) {
      if (work.kindOf(nid) !== TK_JSX_ELEM && work.kindOf(nid) !== TK_JSX_FRAG) continue;
      const ctx = createTirMacroCtx({ work, site: nid, expansionId: asExpansionId(exp++), typeTable: work.types });
      ctx.editor.replaceSiteWith(ctx.editor.typeAssert(ctx.types.typeOfNode(ctx.site), 1 /* as */, ctx.editor.litStr(strTy, "jsx")));
    }
    const sealed = compactWorkSeg(work, "tir");
    for (let id = 1; id < sealed.nodeCount; id++) {
      const k = sealed.kindOf(asNodeId(id));
      assert.ok(k !== TK_JSX_ELEM && k !== TK_JSX_FRAG && k !== TK_JSX_ATTR && k !== TK_JSX_SPREAD);
    }
    const v1 = verifyTirSeg(sealed, { typeTable: sealed.types });
    assert.equal(v1.ok, true, JSON.stringify(v1.diagnostics));
  });
});
