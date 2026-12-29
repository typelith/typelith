import { hash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import * as ts from "../lib/typescript.mjs";
import { parseFrontmatter } from "./frontmatter.mjs";
import { assemble, parseCase } from "./harness-convert.mjs";
import { SUPPORTED_FEATURES, SUPPORTED_INCLUDES, SCOPE_DIRS } from "./scope.mjs";

const features = new Set([...SUPPORTED_FEATURES, "Temporal", "BigInt", "SharedArrayBuffer", "Atomics",
  "Atomics.waitAsync", "Atomics.pause", "iterator-helpers", "uint8array-base64", "Float16Array",
  "BigInt64Array", "BigUint64Array", "String.prototype.matchAll", "class-static-block",
  "ArrayBuffer.prototype.transfer", "resizable-arraybuffer", "regexp-match-indices"]);
const scope = [...SCOPE_DIRS, ...["Temporal", "Iterator", "Uint8Array", "Atomics", "BigInt",
  "SharedArrayBuffer", "Date", "Object/fromEntries", "Object/is", "Object/groupBy"].map(x => "built-ins/" + x)];
const forbidden = new Set(["eval", "Proxy", "arguments", "Function", "$262", "globalThis", "Reflect",
  "fnGlobalObject", "ShadowRealm", "print"]);
export function staticReason(file) {
  function visit(n) {
    if (ts.isWithStatement(n)) return "with";
    if (ts.isIdentifier(n) && forbidden.has(n.text)) return n.text;
    if (ts.isArrayLiteralExpression(n) && n.elements.some(ts.isOmittedExpression)) return "sparse array";
    if (ts.isPropertyAccessExpression(n) || ts.isElementAccessExpression(n)) {
      const key = (n.name ?? n.argumentExpression)?.text;
      if (["__proto__", "prototype", "defineProperty", "defineProperties", "setPrototypeOf",
        "getOwnPropertyDescriptor", "getPrototypeOf", "create"].includes(key)) return "reflection:" + key;
    }
    if (n.kind === ts.SyntaxKind.ThisKeyword) {
      let p = n.parent;
      while (p && !ts.isClassDeclaration(p) && !ts.isClassExpression(p) && !(ts.isSignatureDeclaration(p) && !ts.isArrowFunction(p))) p = p.parent;
      if (!p || ts.isFunctionExpression(p) || ts.isFunctionDeclaration(p)) return "dynamic this";
    }
    return n.forEachChild(visit);
  }
  return visit(file);
}

// Parse / early-error negatives are judged by the front end; every other negative phase needs a run or a resolver.
const syntactic = meta => ["parse", "early"].includes(meta.negative?.phase);

// ONE filter for positives and negatives: scope, flags, features, harness includes and static-subset reasons.
export function exclude(id, meta, body) {
  if (!scope.some(dir => id.startsWith(dir + "/"))) return "outside the selected directories";
  for (const flag of meta.flags)
    if (!["onlyStrict", "async"].includes(flag)) return "script mode:" + flag;
  for (const feature of meta.features) if (!features.has(feature)) return "unsupported feature:" + feature;
  for (const inc of meta.includes) if (!SUPPORTED_INCLUDES.has(inc)) return "unsupported harness:" + inc;
  if (meta.negative && !syntactic(meta)) return "runtime or resolution negative:" + meta.negative.phase;
  if (/^language\/statements\/variable\//.test(id)) return "var semantics";
  return staticReason(parseCase(body));
}

export function select262(dir) {
  const selected = new Map(), excluded = {}, negative = new Map();
  for (const id of readdirSync(dir, { recursive: true }).filter(f => f.endsWith(".js")).sort()) {
    const src = readFileSync(join(dir, id), "utf8");
    const { meta, end } = parseFrontmatter(src);
    if (id.includes("_FIXTURE") || end < 0) { excluded[id] = "fixture/no frontmatter"; continue; }
    const body = src.slice(end);
    const text = body.replace(/^\s*\n/, ""), reason = exclude(id, meta, text);
    if (reason) { excluded[id] = reason; continue; }
    if (syntactic(meta)) {
      // Script tests stay Scripts; only `onlyStrict` fixes the mode (the harness prepends "use strict").
      negative.set(id, { body, strictOnly: meta.flags.includes("onlyStrict") });
      continue;
    }
    let converted;
    try { converted = assemble(meta, text); } catch (error) {
      if (!error.message.startsWith("testTypedArray.js:")) throw error;
      excluded[id] = error.message;
      continue;
    }
    if (/\b(?:testWith\w*TypedArrayConstructors|\w*typedArrayConstructors|\w+TypedArrayConstructors)\b/.test(converted.body)) {
      excluded[id] = "unsupported dynamic typed-array constructor harness";
      continue;
    }
    selected.set(id, { ...converted, async: meta.flags.includes("async"), features: meta.features });
  }
  // Account for every JS path in the pinned archive, including all 8420 previously selected tests.
  const paths = [...selected.keys(), ...negative.keys(), ...Object.keys(excluded)].sort();
  if (hash("sha256", paths.join("\n")) !== "42a603621ec2dc18fed850f1e1d43e4bd8d820185fffb06318ca15e6894bef10")
    throw Error("incomplete test262 path coverage");
  return { selected, negative, excluded };
}
