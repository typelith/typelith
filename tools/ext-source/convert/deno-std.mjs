// denoland/std, the pure algorithm packages: every Deno.test file and what it imports make one program.
//
// Rewrites on top of algorithms.mjs: Deno.test and t.step become it and step; @std/assert comes from the test module;
// assertThrows and assertRejects take a predicate instead of a class; @std/testing/types assertions (types only) go.
// Dropped and counted, one by one with the reason: a test that needs any other Deno API, another testing helper or a
// package from outside. A file is skipped only when something outside its tests needs one.
import { existsSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import * as ts from "../../lib/typescript.mjs";
import { HARNESS, apply, closure, count, dropped, finishAll, listFiles, prerewrite, resetAccounting, skipFile, testAround, textOf, units, walk } from "./algorithms.mjs";
export { accounting, sabotage } from "./algorithms.mjs";

const PACKAGES = ["bytes", "cbor", "collections", "csv", "data_structures", "datetime", "encoding", "math", "semver", "text"];
const PROVIDED = new Set([...HARNESS.matchAll(/^export (?:async )?function (\w+)/gm)].map(m => m[1]));

/** Deno.test / t.step / assertion calls -> the test module. */
export function deno(file, text, tally) {
  const pass = transform => {
    const sf = ts.parse(file, text), edits = [];
    walk(sf, node => transform(node, sf, edits));
    text = apply(text, edits);
  };
  // assertions first: they sit inside the tests, whose text the next pass moves
  pass((node, sf, edits) => {
    if (ts.isImportDeclaration(node) && node.moduleSpecifier.text.startsWith("@std/testing/types")) edits.push([node.getStart(sf), node.end, ""]);
    if (ts.isExpressionStatement(node) && ts.isCallExpression(node.expression) && textOf(node.expression.expression, sf) === "assertType") {
      edits.push([node.getStart(sf), node.end, ";"]);
      count(tally, "type assertion removed");
    }
    if (!ts.isCallExpression(node) || !ts.isIdentifier(node.expression) || !node.expression.text.startsWith("assert")) return;
    if (node.typeArguments) {
      const from = text.indexOf("<", node.expression.end);
      edits.push([from, text.indexOf("(", node.typeArguments.end), ""]);
    }
    const [, second] = node.arguments;
    if (!["assertThrows", "assertRejects"].includes(node.expression.text) || !second) return;
    if (ts.isStringLiteralLikeNode(second) || ts.isTemplateExpression(second))
      edits.push([node.arguments[0].end, node.arguments.at(-1).end, ""]); // a lone string is the assertion's own message
    else if (ts.isIdentifier(second) && second.text !== "undefined")
      edits.push([second.getStart(sf), second.end, `(e: unknown) => e instanceof ${second.text}`]);
  });
  pass((node, sf, edits) => {
    if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return;
    if (node.expression.name.text !== "step" || !ts.isStringLiteralLikeNode(node.arguments[0] ?? node)) return;
    edits.push([node.expression.getStart(sf), node.expression.end, "step"]);
  });
  // Deno.inspect inside a template only words a message or a test name
  let inspects = false;
  pass((node, sf, edits) => {
    if (!ts.isTemplateExpression(node)) return;
    for (const span of node.templateSpans) walk(span.expression, call => {
      if (!ts.isCallExpression(call) || textOf(call.expression, sf) !== "Deno.inspect") return;
      edits.push([call.expression.getStart(sf), call.expression.end, "inspect"]);
      count(tally, "Deno.inspect in a message");
      inspects = true;
    });
  });
  if (inspects) text = `import { inspect } from "lith:cli";\n` + text;
  pass((node, sf, edits) => {
    if (!ts.isCallExpression(node) || textOf(node.expression, sf) !== "Deno.test") return;
    const all = [...node.arguments];
    const object = all.find(a => ts.isObjectLiteralExpression(a));
    const member = key => object?.properties.find(p => p.name && textOf(p.name, sf) === key);
    let name = all[0] && !ts.isObjectLiteralExpression(all[0]) && !ts.isFunctionExpression(all[0]) ? all[0] : member("name")?.initializer;
    let fn = all.at(-1) && !ts.isObjectLiteralExpression(all.at(-1)) ? all.at(-1) : member("fn");
    if (fn && ts.isPropertyAssignment(fn)) fn = fn.initializer;
    const title = name ? textOf(name, sf) : fn?.name ? JSON.stringify(fn.name.text) : undefined;
    let body;
    if (fn && (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn) || ts.isMethodDeclaration(fn))) {
      const async = fn.modifiers?.some(m => m.kind === ts.SyntaxKind.AsyncKeyword) ? "async " : "";
      body = `${async}() => ${textOf(fn.body, sf)}`;
    } else if (fn && ts.isIdentifier(fn)) body = fn.text;
    else if (fn && ts.isShorthandPropertyAssignment(fn)) body = "fn";
    if (!title || !body) { count(tally, "Deno.test not converted"); return; }
    if (member("ignore") && textOf(member("ignore"), sf).includes("true")) { edits.push([node.getStart(sf), node.end, "0"]); count(tally, "test ignored upstream"); return; }
    edits.push([node.getStart(sf), node.end, `it(${title}, ${body})`]);
  });
  return text;
}

/** "@std/data-structures/deque" -> "data_structures/deque.ts", as that package's deno.json exports it. */
function exported(root, spec) {
  const [, name, ...rest] = spec.split("/");
  const dir = name.replaceAll("-", "_"), config = join(root, dir, "deno.json");
  if (!existsSync(config)) return null;
  const exports = JSON.parse(readFileSync(config, "utf8")).exports ?? {};
  const to = exports[rest.length ? "./" + rest.join("/") : "."];
  return to ? posix.join(dir, to) : null;
}

/**
 * Removes from a converted test file the tests (or steps) that use a Deno API, an assertion the test module has not got,
 * or a binding of an import that cannot be had, and then those imports. Returns why the file cannot go, or undefined.
 */
function prune(entry, text, locate, tally, drops = []) {
  const sf = ts.parse("/" + entry, text), edits = [], lacking = new Map();
  for (const node of sf.imports) {
    const to = locate(entry, node.text), declaration = node.parent ?? sf.statements.find(s => s.moduleSpecifier === node);
    const clause = declaration?.importClause, named = clause?.namedBindings?.elements;
    const names = [clause?.name, clause?.namedBindings?.name, ...(named ?? [])].filter(Boolean);
    const bad = names.filter(b => to === null || (to === "harness.ts" && !PROVIDED.has((b.propertyName ?? b.name ?? b).text) && !["Body", "Match"].includes((b.name ?? b).text)));
    if (!bad.length && to !== null) continue;
    for (const b of bad) lacking.set((b.name ?? b).text, to === null ? "import " + node.text : "assertion " + (b.propertyName ?? b.name).text);
    const kept = to === null ? [] : named.filter(b => !bad.includes(b)).map(b => textOf(b, sf));
    edits.push([declaration.getStart(sf), declaration.end, kept.length ? `import { ${kept.join(", ")} } from ${JSON.stringify(node.text)};` : ""]);
  }
  text = apply(text, edits);
  for (;;) {
    const file = ts.parse("/" + entry, text);
    let use;
    // `array.join` and `{ join: 1 }` name a member, not the binding
    const members = new Set();
    walk(file, node => {
      if (ts.isPropertyAccessExpression(node) || ts.isPropertyAssignment(node)) members.add(node.name.getStart(file));
    });
    walk(file, node => {
      if (use) return;
      if (ts.isImportDeclaration(node)) return;
      if (ts.isPropertyAccessExpression(node) && textOf(node.expression, file) === "Deno") use = { at: node.getStart(file), why: "Deno." + node.name.text };
      else if (ts.isIdentifier(node) && lacking.has(node.text) && !members.has(node.getStart(file))) use = { at: node.getStart(file), why: lacking.get(node.text) };
    });
    if (!use) return { text };
    const found = testAround(entry, text, use.at);
    if (!found) return { text, why: use.why + " outside a test" };
    console.log(`dropped ${entry.replace(/_test\.ts$/, "")}: ${found.kind} ${found.name}: ${use.why}`);
    count(tally, `${found.kind} dropped for ${use.why}`);
    const after = apply(text, [found.edit]);
    drops.push(dropped(entry, text, after, use.why));
    text = after;
  }
}
function build(entry, root, tally) {
  const drops = [];
  const locate = (from, spec) => {
    if (spec.startsWith("lith:")) return undefined;
    if (spec === "harness") return "harness.ts";
    if (/^@std\/assert(\/(?!equal$)[\w-]+)?$/.test(spec) || /(^|\/)assert\/(?!equal\.ts)[\w-]+\.ts$/.test(spec)) return "harness.ts";
    // mocks and fake time are a test framework of their own; @std/path serves only file names of test data
    if (/^@std\/(testing|path)(\/|$)/.test(spec)) return null;
    if (spec.startsWith("@std/")) return exported(root, spec);
    if (!spec.startsWith(".")) return null;
    const to = posix.join(posix.dirname(from), spec);
    return existsSync(join(root, to)) ? to : null;
  };
  const prepare = (path, text) => {
    text = prerewrite("/" + path, text, tally);
    if (path !== entry) return text;
    // `ignore: true` tests are gone after deno(); anything else it lost would break the count in finishAll.
    const ignored = tally["test ignored upstream"] ?? 0, converted = deno("/" + path, text, tally);
    const n = (tally["test ignored upstream"] ?? 0) - ignored;
    if (n) drops.push({ reason: "ignored upstream", cases: n, sites: units(path, text).sites - units(path, converted).sites });
    const pruned = prune(entry, converted, locate, tally, drops);
    text = pruned.text;
    why = pruned.why;
    const used = ["it", "step"].filter(n => new RegExp(`(^|[^.\\w])${n}\\(`, "m").test(text));
    return `import { ${used.join(", ")} } from "harness";\n` + text;
  };
  let why;
  const made = closure(entry, path => readFileSync(join(root, path), "utf8"), locate, prepare);
  return { ...made, why, drops };
}

/** Why a converted program cannot be one of ours, or undefined: the Deno APIs of the sources a test imports. */
function unfit(files) {
  for (const [path, text] of files) {
    const sf = ts.parse("/" + path, text);
    let why;
    walk(sf, node => {
      if (ts.isPropertyAccessExpression(node) && textOf(node.expression, sf) === "Deno") why ??= "Deno." + node.name.text;
    });
    if (why) return why + " in " + path;
  }
}

export async function convert(dir, { limit }) {
  resetAccounting();
  const root = join(dir, "src"), tally = {}, programs = [];
  const tests = PACKAGES.flatMap(p => listFiles(root, p)).filter(p => p.endsWith("_test.ts")).sort();
  for (const entry of tests) {
    if (programs.length >= limit) break;
    const source = units(entry, readFileSync(join(root, entry), "utf8"));
    const made = build(entry, root, tally), { files, missing, drops } = made, id = entry.replace(/_test\.ts$/, "");
    const why = made.why ?? (missing.length ? "import " + [...new Set(missing)].join(" ") : unfit(files))
      ?? (!Number.isSafeInteger(source.cases) ? "the source does not say how many tests it has" : undefined);
    if (why) { skipFile(id, source, why); count(tally, "files skipped"); continue; }
    programs.push({ id, entry, files, source, drops });
  }
  return finishAll(programs, tally, tests.length);
}

export function selfTest() {
  const tally = {};
  const out = deno("/t.ts", `Deno.test({ name: "n", async fn(t) { await t.step("s", () => { assertThrows(() => f(), RangeError, "m"); }); } });\n`, tally);
  if (out !== `it("n", async () => { await step("s", () => { assertThrows(() => f(), (e: unknown) => e instanceof RangeError, "m"); }); });\n`) throw Error("deno rewrite: " + out);
  if (!PROVIDED.has("assertEquals") || PROVIDED.has("assertSpyCalls")) throw Error("provided assertions");
  if (unfit(new Map([["a.ts", "Deno.readFileSync('x');\n"]])) !== "Deno.readFileSync in a.ts") throw Error("a Deno API was accepted");
  const locate = (_, spec) => spec === "harness" ? "harness.ts" : null;
  const pruned = prune("a_test.ts", `import { spy } from "mock";\nimport { assertEquals, assertSpy } from "harness";\nit("a", () => { spy(); });\nit("b", () => { assertSpy(); });\nit("c", () => { Deno.open(); });\nit("d", () => { assertEquals(1, 1); });\n`, locate, {});
  if (pruned.why || pruned.text !== `\nimport { assertEquals } from "harness";\n;\n;\n;\nit("d", () => { assertEquals(1, 1); });\n`) throw Error("prune: " + pruned.why + pruned.text);
  const member = prune("b_test.ts", `import { join } from "mock";\nit("a", () => { [1].join(); });\n`, locate, {});
  if (member.text !== `\nit("a", () => { [1].join(); });\n`) throw Error("prune a member name: " + member.text);
}
