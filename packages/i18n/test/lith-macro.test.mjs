// Unit tests for @typelith/i18n/src/lith-macro.ts (t`...`, msg`...`, plural, select, <Trans>, finalize) & runtime key table.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import { macro, finalize, messageKey } from "../src/lith-macro.ts";
import { segment, T } from "../../compiler/test/support/macro-segment.mjs";
import { parseIcu, printIcu } from "../src/icu.ts";
import { parsePo } from "../src/po.ts";
import { moduleReferences, parse } from "../compiler/syntax.ts";

/** The specifiers outside the package that `entry` and the files it leads to load when they run (types are erased first). */
function loadedPackages(entry) {
  const found = new Set(), files = new Set([entry]);
  for (const file of files) {
    const lease = parse(file, stripTypeScriptTypes(readFileSync(file, "utf8")));
    try {
      for (const { specifier } of moduleReferences(lease.sourceFile)) {
        if (specifier?.startsWith(".")) files.add(join(dirname(file), specifier.replace(/\.js$/, ".ts")));
        else found.add(specifier ?? "import() of an expression");
      }
    } finally {
      lease.dispose();
    }
  }
  return found;
}

const DIR = dirname(fileURLToPath(import.meta.url));
const PKG_DIR = join(DIR, "..");

function catalog(moduleKey) {
  const f = segment(moduleKey);
  const { tt, declare, s, n, u, v } = f;
  const strings = tt.internArray(s, true), numbers = tt.internArray(n, true);
  declare("@typelith/i18n:src/internal.ts", {
    messageByKey: [s, s, strings, numbers], descriptorByKey: [u, s, strings, numbers, strings, strings],
    rich: [u, s, u, u], plain: [s, s], formatNumber: [s, s, n, s],
    pluralCategory: [s, s, n, tt.internPrimitive(T.TY_BOOLEAN)],
    register: [v, strings, n, u], registerKeys: [v, strings],
  });
  return f;
}

/** `() => { site; }` */
const inFunction = (b, type, site) => b.arrowFn(type, 0, b.block([b.exprStmt(site)]));

test("native: I18N006 at the top level, {dir} catalogs, the project's source locale, and no element or boolean in <Trans>", () => {
  const { b, tt, s, u, v, fn, str, imported, input, jsx, run } = catalog("app:src/pages/main.tsx");
  const strings = tt.internArray(s, true), read = [];
  const site = () => b.taggedTemplate(s, imported("@typelith/i18n:src/macro.d.ts#t", fn(s, strings, u)), [b.arrayLit(strings, [str("Done")]), b.arrayLit(strings, [str("Done")])]);
  const project = { dir: "/proj", dev: false, locales: ["zh-Hans", "en"], readText: (p) => {
    read.push(p);
    return p === "package.json" ? '{"lith":{"sourceLocale":"zh-Hans"}}' : 'msgid "Done"\nmsgstr "ok"\n';
  } };
  const options = { missing: "error", catalogs: "src/{dir}/locales/{locale}.po" };
  const inside = site();
  assert.deepEqual(run(macro, inside, { root: inFunction(b, fn(v), inside), options, project }).diagnostics, []);
  assert.deepEqual(read.filter((p) => p.endsWith(".po")), ["src/pages/locales/en.po"]);
  const codes = (node, root) => run(macro, node, { root, options, project }).diagnostics.map((d) => /I18N\d+/.exec(d.message)?.[0]);
  const top = site();
  assert.deepEqual(codes(top, top), ["I18N006"]);
  const flag = input("show", tt.internPrimitive(T.TY_BOOLEAN));
  const trans = jsx("@typelith/i18n:src/macro.d.ts#Trans", {}, [str("Read "), flag]);
  assert.deepEqual(codes(trans, inFunction(b, fn(v), trans)), ["I18N005"]);
});

test("icu.ts and po.ts parse and round-trip cleanly in pure TS", () => {
  const ast = parseIcu("Hello {name}, {n, plural, =0 {none} one {# item} other {# items}}!");
  assert.equal(printIcu(ast), "Hello {name}, {n, plural, =0 {none} one {# item} other {# items}}!");
  const po = parsePo('msgid "Hello {name}"\nmsgstr "你好 {name}"\n');
  assert.equal(po.entries.length, 1);
  assert.equal(po.entries[0].str, "你好 {name}");
});

test("missing: \"warn\" reports each locale without a translation, at the message", () => {
  const po = 'msgid "Done"\nmsgstr "完成"\n\nmsgid "Empty"\nmsgstr ""\n\n#, fuzzy\nmsgid "Guess"\nmsgstr "猜"\n';
  const project = { dir: "/proj", dev: false, locales: ["en", "zh-Hans"], readText: (p) => (p === "package.json" ? '{"name":"app"}' : po) };
  const { b, s, u, v, fn, str, tt, imported, run } = catalog();
  const strings = tt.internArray(s, true);
  const reports = (text, missing) => {
    const site = b.taggedTemplate(s, imported("@typelith/i18n:src/macro.d.ts#t", fn(s, strings, u)), [b.arrayLit(strings, [str(text)]), b.arrayLit(strings, [str(text)])]);
    const { diagnostics } = run(macro, site, { root: inFunction(b, fn(v), site), options: { sourceLocale: "en", missing, catalogs: "locales/{locale}.po" }, project });
    return diagnostics.map((d) => [d.severity, /I18N002: .*/.exec(d.message)?.[0]]);
  };
  assert.deepEqual(reports("Done", "warn"), []);
  assert.deepEqual(reports("Empty", "warn"), [["warning", 'I18N002: no zh-Hans translation of "Empty"']]);
  assert.deepEqual(reports("Guess", "warn"), [["warning", 'I18N002: no zh-Hans translation of "Guess" (the entry is fuzzy)']]);
  assert.deepEqual(reports("Absent", "warn"), [["warning", 'I18N002: no zh-Hans translation of "Absent"']]);
  assert.deepEqual(reports("Empty", "source"), []);
});

test("t`Hello ${name}`, msg`...` with plural, select, <Trans>, and finalize() prelude", () => {
  // The catalogs are project files the macro reads through ctx.project; the project's locales are the default list.
  const files = new Map([[
    "/proj/locales/zh-Hans.po",
    [
      'msgid "Hello {name}"',
      'msgstr "你好 {name}"',
      "",
      'msgid "{count, plural, one {# item} other {# items}}"',
      'msgstr "{count, plural, other {# 个项目}}"',
      "",
      'msgid "Read <0>the docs</0>, {name}"',
      'msgstr "阅读<0>文档</0>，{name}"',
    ].join("\n"),
  ]]);
  const read = [];
  const project = {
    dir: "/proj",
    dev: true,
    locales: ["en", "zh-Hans"],
    readText: (p) => {
      const abs = p.startsWith("/") ? p : `/proj/${p}`;
      read.push(abs);
      return files.get(abs);
    },
  };
  const options = { sourceLocale: "en", missing: "error", catalogs: "locales/{locale}.po" };

  const { w, tt, b, s, n, u, v, fn, str, input, imported, object, call, jsx, run, arg, target } = catalog();
  const strings = tt.internArray(s, true);
  function tagged(name, result, parts, value) {
    const tag = imported("@typelith/i18n:src/macro.d.ts#" + name, fn(result, strings, u));
    const array = () => b.arrayLit(strings, parts.map(str));
    const site = b.taggedTemplate(result, tag, [array(), array(), value]);
    assert.deepEqual(run(macro, site, { root: inFunction(b, fn(v), site), options, project }).diagnostics, []);
    return site;
  }
  const tSite = tagged("t", s, ["Hello ", ""], input("name", s));
  assert.equal(target(tSite), "@typelith/i18n:src/internal.ts#messageByKey");
  assert.equal(T.readLitStr(w, arg(tSite, 0)), messageKey("default", undefined, "Hello {name}"));

  const forms = object({ one: str("# item"), other: str("# items") });
  const plural = call("@typelith/i18n:src/macro.d.ts#plural", s, [input("count", n), forms]);
  const msgSite = tagged("msg", u, ["", ""], plural);
  assert.equal(target(msgSite), "@typelith/i18n:src/internal.ts#descriptorByKey");

  const link = jsx("@lapisui/core:src/dom/elements.ts#Link", {}, [str("the docs")]);
  const trans = jsx("@typelith/i18n:src/macro.d.ts#Trans", {}, [str("Read "), link, str(", "), input("name", s)]);
  const ctx = run(macro, trans, { root: inFunction(b, fn(v), trans), options, project });
  assert.deepEqual(ctx.diagnostics, []);
  assert.equal(target(trans), "@typelith/i18n:src/internal.ts#rich");
  const closures = ctx.reader.readArrayElems(arg(trans, 1));
  assert.equal(closures.length, 1);
  const body = ctx.reader.readArrowFn(closures[0]).body;
  const [ret] = ctx.reader.readBlockStmts(body);
  assert.equal(w.kindOf(ctx.reader.readReturn(ret)), T.TK_JSX_ELEM);

  const fin = catalog("@typelith/i18n:$finalize");
  const prelude = fin.run(finalize, T.NO_NODE, { collections: w.collections(), options, project });
  assert.ok(read.includes("/proj/locales/zh-Hans.po"));
  assert.deepEqual(prelude.diagnostics, []);
  assert.equal(fin.w.rootCount(), 2);
  const [reg, keys] = fin.calls();
  assert.equal(fin.target(reg), "@typelith/i18n:src/internal.ts#register");
  assert.equal(fin.target(keys), "@typelith/i18n:src/internal.ts#registerKeys");
  const size = (site, index) => prelude.reader.readArrayElems(fin.arg(site, index)).length;
  assert.equal(size(reg, 0), 2);
  assert.equal(size(reg, 2), 2);
  assert.equal(size(keys, 0), 3);
});

test("an expression that is both text and number is an argument of its own, evaluated once", () => {
  const { b, n, s, v, fn, str, object, call, run, arg } = catalog();
  const next = call("app:src/values.ts#next", n, []);
  const both = call("@typelith/i18n:src/macro.d.ts#t", s, [object({ message: str("{x} / {x, number}"), values: object({ x: next }) })]);
  const project = { dir: "/proj", dev: true, locales: ["en"], readText: () => undefined };
  assert.deepEqual(run(macro, both, { root: inFunction(b, fn(v), both), options: { sourceLocale: "en", missing: "source", catalogs: "locales/{locale}.po" }, project }).diagnostics, []);
  assert.equal(arg(both, 0), next);
});

test("@typelith/i18n package.json declares lith.macro and lith-macro.ts has zero node:* deps", () => {
  const pkg = JSON.parse(readFileSync(join(PKG_DIR, "package.json"), "utf8"));
  assert.equal(pkg.lith.macro.entry, "./src/lith-macro.ts");
  assert.equal(pkg.lith.macro.finalize, true);
  assert.ok(pkg.lith.macro.triggers.includes("@typelith/i18n:src/macro.d.ts#t"));
  assert.ok(pkg.lith.macro.triggers.includes("@typelith/i18n:src/macro.d.ts#Trans"));

  assert.deepEqual([...loadedPackages(join(PKG_DIR, "src/lith-macro.ts"))], ["@typelith/compiler/macro-sdk"]);
});

test("loadedPackages follows what runs, not what is erased", () => {
  const dir = mkdtempSync(join(tmpdir(), "loaded-packages-"));
  try {
    for (const [name, text] of Object.entries({
      "main.ts": 'import "node:fs";\nimport { b } from "./b.js";\nimport type { T } from "node:net";\nimport type { U } from "./erased.ts";\nexport const x: T | U | number = b;\n',
      "b.ts": 'export * from "./c.ts";\nexport { a as b } from "node:path";\n',
      "c.ts": 'import * as main from "./main.ts";\nexport const load = () => import("node:os");\nexport type { S } from "node:dns";\nvoid main;\n',
      "erased.ts": 'import "node:http";\nexport type U = string;\n',
    })) writeFileSync(join(dir, name), text);
    assert.deepEqual([...loadedPackages(join(dir, "main.ts"))].sort(), ["node:fs", "node:os", "node:path"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("default ESM macro exports cover all eight compiler triggers", async () => {
  const fallback = await import("@typelith/i18n/macro");
  const names = ["Trans", "date", "msg", "num", "plural", "select", "selectOrdinal", "t"];
  const pkg = JSON.parse(readFileSync(join(PKG_DIR, "package.json"), "utf8"));
  assert.deepEqual(Object.keys(fallback).sort(), names);
  assert.deepEqual(pkg.lith.macro.triggers.slice().sort(), names.map(name => `@typelith/i18n:src/macro.d.ts#${name}`));
  for (const name of names) assert.throws(() => fallback[name](), new RegExp(`${name} was not expanded`));
});

test("finalize emits register() with empty catalogs when messages.length === 0 and reports I18N006 on mismatched duplicate keys or top-level t(desc)", () => {
  const project = { dir: "/proj", dev: false, locales: ["en", "zh-Hans"], readText: () => undefined };
  const options = { sourceLocale: "en", missing: "warning" };

  // 1) 0 messages: finalize still emits register(locales, 0, [() => [], () => []])
  const emptyFin = catalog("@typelith/i18n:$finalize-empty");
  const emptyRes = emptyFin.run(finalize, T.NO_NODE, { collections: [], options, project });
  assert.deepEqual(emptyRes.diagnostics, []);
  assert.equal(emptyFin.w.rootCount(), 1);
  const [regOnly] = emptyFin.calls();
  assert.equal(emptyFin.target(regOnly), "@typelith/i18n:src/internal.ts#register");
  assert.equal(emptyRes.reader.readArrayElems(emptyFin.arg(regOnly, 0)).length, 2);
  assert.equal(emptyRes.reader.readArrayElems(emptyFin.arg(regOnly, 2)).length, 2);

  // 2) Duplicate message key across collections with mismatched placeholder slots -> I18N006
  const dupFin = catalog("@typelith/i18n:$finalize-dup");
  const key = messageKey("default", undefined, "Count {x}");
  const collections = [
    { namespace: "i18n", key, payload: JSON.stringify({ key, catalog: "default", context: undefined, comment: undefined, id: "Count {x}", slots: { s: ["x"], n: [] }, translations: {} }) },
    { namespace: "i18n", key, payload: JSON.stringify({ key, catalog: "default", context: undefined, comment: undefined, id: "Count {x}", slots: { s: [], n: ["x"] }, translations: {} }) },
  ];
  const dupRes = dupFin.run(finalize, T.NO_NODE, { collections, options, project });
  assert.equal(dupRes.diagnostics.length, 1);
  assert.match(dupRes.diagnostics[0].message, /I18N006/);

  // 3) t(descriptor) at module top level -> I18N006
  const { s, u, input, call, run } = catalog("app:src/top.ts");
  const desc = input("desc", u);
  const topTranslate = call("@typelith/i18n:src/macro.d.ts#t", s, [desc]);
  const topRes = run(macro, topTranslate, { root: topTranslate, options, project });
  assert.equal(topRes.diagnostics.length, 1);
  assert.match(topRes.diagnostics[0].message, /I18N006/);
});
