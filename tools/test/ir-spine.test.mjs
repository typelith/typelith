import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { relative, resolve, dirname } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { closeControls, discoverSpineFiles, evaluateContracts, normalizeIrText, parseSpineDoc, renderSpineDoc } from "../ir-spine.mjs";
import { stripMarkdownCode, stripRustComments } from "../gates/lex-strip.mjs";

const LITH = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

test("every tests/spine/**/*.spine.md probe satisfies minimalism & @proves rules", () => {
  const files = discoverSpineFiles();
  assert.ok(files.length >= 25, `expected >= 25 curated spine probes, found ${files.length}`);
  for (const file of files) {
    const rel = relative(LITH, file);
    const parsed = parseSpineDoc(readFileSync(file, "utf8"), rel);
    assert.ok(parsed.proves.length >= 15, `${rel}: @proves must describe a concrete compiler invariant`);
    assert.ok(parsed.contracts.length >= 1, `${rel}: must declare at least one hard IR stage contract`);
  }
});

test("ir-spine parser, normalizer, contract evaluator, and renderer round-trip", () => {
  const sample = `# Demo Probe\n\n\`\`\`ts\n// @proves: sample invariant check for unit testing\n// @fn: demo\n// @ll-require: mul i32\n// @ll-forbid: @lithrt_value_\nexport function demo(x: number): number { return x * 2; }\n\`\`\`\n`;
  const doc = parseSpineDoc(sample, "demo.spine.md");
  assert.equal(doc.focusFn, "demo");
  assert.equal(doc.contracts.length, 2);

  const norm = normalizeIrText("define i32 @lithfn_demo_0123456789abcdef(ptr %iso) {\n  %0 = mul i32 1, 2\n}\n");
  assert.ok(norm.includes("@lithfn_demo_<H>"));

  assert.deepEqual(evaluateContracts({ tir: "", hir: "", mir: "", ll: norm }, doc.contracts), []);
  const bad = evaluateContracts({ tir: "", hir: "", mir: "", ll: "call i64 @lithrt_value_add()" }, doc.contracts);
  assert.equal(bad.length, 2);

  const rendered = renderSpineDoc(doc, { tir: "t", hir: "h", mir: "m", ll: norm });
  const reparsed = parseSpineDoc(rendered, "demo.spine.md");
  assert.equal(reparsed.snapshots.ll, norm);

  const tsxSample = `# TSX Probe\n\n\`\`\`tsx\n// @proves: lapis TSX macro lowers intrinsic JSX into hostElement commands\n// @macro: lapis\n// @file: sub.ts\nexport const K = 1;\n// @file: main.tsx\n// @hir-forbid: TK_JSX_ELEM\nexport const v = 1;\n\`\`\`\n`;
  const tsxDoc = parseSpineDoc(tsxSample, "tsx.spine.md");
  assert.equal(tsxDoc.lang, "tsx");
  assert.equal(tsxDoc.entryName, "main.tsx");
  assert.equal(tsxDoc.macroMode, "lapis");
  assert.equal(tsxDoc.files.size, 2);
  assert.ok(tsxDoc.files.has("sub.ts") && tsxDoc.files.has("main.tsx"));
});

test("a forbidden pattern counts only when some compiled module prints it", () => {
  const all = {
    *tir() { yield "(TK_JSX_ELEM)"; },
    *hir() { yield "(HK_CALL)"; yield "(HK_LOOP)"; },
    *mir() { yield "rc.inc v0"; },
    *ll() { yield "call void @lithrt_gc_release()"; },
  };
  const open = new Set(["hir HK_LOOP", "hir TK_JSX_ELEM", "mir rc.inc", "mir TK_JSX_ELEM", "ll /gc_(retain|release)/", "ll lithrt_rc_release"]);
  closeControls(open, all);
  assert.deepEqual([...open], ["mir TK_JSX_ELEM", "ll lithrt_rc_release"]);
});

test("lex-strip handles Rust nested comments, C-strings, and Markdown code blocks", () => {
  const rs = `const A: &CStr = c"/* not a comment */ // still string"; /* outer /* inner */ end */ // line\nlet x = 1;`;
  const rsStripped = stripRustComments(rs);
  assert.ok(rsStripped.includes(`c"/* not a comment */ // still string"`));
  assert.ok(!rsStripped.includes("inner"));
  assert.equal(rs.split("\n").length, rsStripped.split("\n").length);

  const md = "See [real](doc.md) and `[fake](missing.md)`:\n```rust\nfn f() { arr[0](missing.rs); }\n```\n";
  const mdStripped = stripMarkdownCode(md);
  assert.ok(mdStripped.includes("[real](doc.md)"));
  assert.ok(!mdStripped.includes("missing.md"));
  assert.ok(!mdStripped.includes("missing.rs"));
});
