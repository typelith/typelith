// Type-level check of the common shape of all @lapisui/* capability contracts and public entries.
import assert from "node:assert/strict";
import { existsSync, globSync, mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import * as ts from "../../../tools/lib/typescript.mjs";

const PACKAGES = resolve(import.meta.dirname, "../..");
const STD_LIB = resolve(PACKAGES, "std/lib");
// Not in the common form yet; the test turns red as soon as a package here no longer violates the rules.
const IN_PROGRESS = new Set(["audio", "video", "camera"]);
// Deliberate exceptions (two-way ratcheted too): play-billing follows Google Play Billing's BillingClient shape.
const EXCEPTIONS = new Set(["play-billing"]);
const PROBE = join(PACKAGES, "lapis-capability-types/__shape_probe__.d.ts");
const PROBE_SRC = `import type { Feed, Lease, Permission, PlatformError } from "./src/index.ts";
export declare const feed: Feed<unknown>, lease: Lease, disposable: AsyncDisposable, signal: AbortSignal, error: Error, platformError: PlatformError, permission: Permission<unknown>;`;

const isUsable = t => t !== undefined && (t.flags & (ts.TypeFlags.Any | ts.TypeFlags.Never | ts.TypeFlags.Unknown)) === 0;
const arms = (c, t) => (t.isUnionType() ? t.getTypes() : [t]).map(x => c.getNonNullableType(x)).filter(isUsable);

function hasPermissionStates(c, t, seen = new Set()) {
  if (!isUsable(t) || seen.has(t)) return false;
  seen.add(t);
  if (t.isUnionType()) {
    const lits = new Set(t.getTypes().filter(x => x.isStringLiteralType()).map(x => x.value));
    return (lits.has("granted") && lits.has("denied")) || t.getTypes().some(x => hasPermissionStates(c, x, seen));
  }
  return t.isObjectType() && c.getPropertiesOfType(t).some(p => hasPermissionStates(c, c.getTypeOfSymbol(p), seen));
}

function hasSignalOption(c, sig, signalType) {
  return sig.getParameters().some(p => {
    const prop = c.getPropertyOfType(c.getNonNullableType(c.getTypeOfSymbol(p)), "signal");
    return prop !== undefined && ((prop.flags & ts.SymbolFlags.Optional) !== 0 || c.isTypeAssignableTo(c.getUndefinedType(), c.getTypeOfSymbol(prop)))
      && c.isTypeAssignableTo(signalType, c.getTypeOfSymbol(prop));
  });
}

function checkFiles(files) {
  const opts = {
    target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext,
    strict: true, exactOptionalPropertyTypes: true, allowImportingTsExtensions: true, noLib: true, types: [],
  };
  using prog = ts.createProgram([join(STD_LIB, "lib.esnext.d.ts"), join(STD_LIB, "lib.lith.web.d.ts"), PROBE, ...files], opts, { virtual: { [PROBE]: PROBE_SRC } });
  const { program, checker: c } = prog;
  const probe = Object.fromEntries(c.getExportsOfModule(c.getSymbolAtLocation(program.getSourceFile(PROBE))).map(s => [s.name, c.getTypeOfSymbol(s)]));
  const platformErrorSym = probe.platformError.getSymbol();
  const isFeed = t => isUsable(t) && c.isTypeAssignableTo(t, probe.feed);
  const isError = t => isUsable(t) && t.isObjectType() && c.isTypeAssignableTo(t, probe.error);
  const isBadDisposable = t => isUsable(t) && c.isTypeAssignableTo(t, probe.disposable) && !c.isTypeAssignableTo(t, probe.lease);
  const problems = [];

  for (const file of files) {
    const sf = program.getSourceFile(file), mod = sf && c.getSymbolAtLocation(sf);
    if (!mod) continue;
    const exports = c.getExportsOfModule(mod);
    const hasPermissionObj = exports.some(s => {
      const target = s.flags & ts.SymbolFlags.Alias ? c.getAliasedSymbol(s) : s;
      const t = target.flags & ts.SymbolFlags.Value ? c.getTypeOfSymbol(target) : undefined;
      return isUsable(t) && c.isTypeAssignableTo(t, probe.permission);
    });
    const checkedTypes = new Set();
    const checkDisposable = (where, t) => {
      for (const a of arms(c, t)) if (isBadDisposable(a)) problems.push(`${where}: AsyncDisposable is not a Lease`);
    };
    const checkCallable = (where, type, topLevel) => {
      for (const sig of type.getCallSignatures()) {
        const ret = sig.getReturnType();
        const awaited = c.getPropertyOfType(ret, "then") ? c.getAwaitedType(ret) : undefined;
        if (awaited && arms(c, awaited).some(isFeed)) problems.push(`${where}: returns Promise<Feed<...>> instead of Feed<...>`);
        if (arms(c, ret).some(isFeed) && !hasSignalOption(c, sig, probe.signal)) problems.push(`${where}: Feed without { signal?: AbortSignal }`);
        const value = awaited ?? ret;
        if (topLevel && !hasPermissionObj && awaited && hasPermissionStates(c, awaited)) problems.push(`${where}: Permission states without a Permission object`);
        checkDisposable(where, value);
        for (const a of arms(c, value)) checkMembers(where, a);
      }
    };
    const checkMembers = (where, t) => {
      if (!isUsable(t) || !t.isObjectType() || checkedTypes.has(t) || isFeed(t)) return;
      checkedTypes.add(t);
      for (const m of c.getPropertiesOfType(t)) {
        const decl = m.declarations?.[0]?.resolve();
        if (decl && !dirname(decl.getSourceFile().fileName).startsWith(STD_LIB)) checkCallable(`${where}.${m.name}`, c.getTypeOfSymbol(m), false);
      }
    };
    for (const sym of exports) {
      const target = sym.flags & ts.SymbolFlags.Alias ? c.getAliasedSymbol(sym) : sym, where = `${file}:${sym.name}`;
      if (target.flags & ts.SymbolFlags.Value) {
        const vt = c.getTypeOfSymbol(target);
        checkCallable(where, vt, true);
        if (target !== platformErrorSym && vt.getConstructSignatures().some(cs => isError(cs.getReturnType()))) problems.push(`${where}: custom error class`);
      }
      if (target.flags & (ts.SymbolFlags.Type | ts.SymbolFlags.Class)) {
        const dt = c.getDeclaredTypeOfSymbol(target);
        if (target !== platformErrorSym && isError(dt)) problems.push(`${where}: custom error type`);
        checkDisposable(where, dt);
        checkMembers(where, dt);
      }
    }
  }
  return problems;
}

test("all capability contracts and entries follow the common shape", () => {
  const all = globSync("*/src/contract*.ts", { cwd: PACKAGES }).sort().flatMap(contract => {
    const dir = join(PACKAGES, contract.split("/")[0]);
    const manifest = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    const entries = Object.values(manifest.exports ?? {}).filter(v => typeof v === "string").map(v => resolve(dir, v));
    return [...new Set([join(PACKAGES, contract), ...entries.filter(existsSync)])];
  });
  const found = checkFiles(all);
  const allowed = new Set([...IN_PROGRESS, ...EXCEPTIONS]);
  for (const pkg of allowed) assert.ok(found.some(p => p.startsWith(join(PACKAGES, pkg) + "/")), `${pkg} no longer violates the shape rules; remove it`);
  assert.deepEqual(found.filter(p => ![...allowed].some(pkg => p.startsWith(join(PACKAGES, pkg) + "/"))), []);
});

test("each shape rule catches a wrong contract and accepts a compliant Lease/Feed", () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "cap-shape-"));
  const cap = JSON.stringify(join(PACKAGES, "lapis-capability-types/src/index.ts"));
  const cases = [
    ["promise-feed", `import type { Feed } from ${cap}; export declare function f(o?: { signal?: AbortSignal }): Promise<Feed<number>>;`],
    ["no-signal", `import type { Feed } from ${cap}; export declare function f(): Feed<number>;`],
    ["perm-fn", `export declare function f(): Promise<"prompt" | "granted" | "denied">;`],
    ["error-class", `export declare class MyError extends Error { code: string; }`],
    ["error-iface", `export interface MyError extends Error { code: string; }`],
    ["bad-disposable", `export interface Raw extends AsyncDisposable { stop(): Promise<void>; }`],
  ];
  for (const [name, text] of cases) {
    const file = join(dir.path, `${name}.d.ts`);
    writeFileSync(file, text);
    assert.ok(checkFiles([file]).length > 0, `expected ${name} to fail`);
  }
  const ok = join(dir.path, "ok.d.ts");
  writeFileSync(ok, `import type { Feed, Lease, Permission, PlatformError } from ${cap}; export { PlatformError }; export interface Handle extends Lease { events(o?: { signal?: AbortSignal }): Feed<number>; } export declare const permission: Permission; export declare function open(): Promise<Handle>;`);
  assert.deepEqual(checkFiles([ok]), []);
});
