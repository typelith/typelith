// The registrations of the native prelude, exactly as the production finalize emits them, one `name(args);` line per call.
import assert from "node:assert/strict";
import { createContext as create } from "../../dist/lapis-compiler/src/transform.js";
import { finalize } from "../../dist/lapis-compiler/src/lith-macro.js";
import { lapis, T } from "./lapis-segment.mjs";

const added = new WeakMap();

/** transform.js createContext that also keeps the collection entries added to it, for nativeModule. */
export function createContext(theme) {
  const ctx = create(theme), entries = [], add = ctx.add;
  added.set(ctx, entries);
  ctx.add = more => { add.call(ctx, more); entries.push(...more); };
  return ctx;
}

/** Run finalize over the entries of `ctx`. The theme is read from its text through the project, as in a build; an error of the
 *  finalizer is thrown with its message. `unknownClass` is the option of the same name. */
export function nativeModule(ctx, { theme, unknownClass, readAsset } = {}) {
  const f = lapis("@lapisui/compiler:$finalize");
  assert.ok(ctx.theme === undefined || theme !== undefined, "pass the text of the context's theme");
  const project = { dev: false, dir: "/app", locales: ["en"], readText: file => file === "/app/lith.theme.ts" ? theme : undefined, readAsset };
  const collections = added.get(ctx).map((entry, i) => ({ namespace: "lapis", key: String(i), payload: JSON.stringify(entry) }));
  const { diagnostics, reader } = f.run(finalize, T.NO_NODE, { collections, options: { unknownClass }, project });
  if (diagnostics.length > 0) throw new Error(diagnostics.map(d => d.message).join("\n"));
  const calls = f.calls();
  if (calls.length === 0) return "";
  assert.deepEqual(calls.map(f.target), ["@lapisui/core:src/host/native/session.ts#registerSurfaceProgram"]);
  const literal = e => {
    if (f.w.is(e, T.HK_LIT_STR)) return JSON.stringify(reader.readStr(e));
    if (f.w.is(e, T.HK_LIT_NUM)) return String(reader.readNum(e));
    if (f.w.is(e, T.HK_LIT_BOOL)) return String(reader.readBool(e));
    return "[" + reader.readArrayElems(e).map(literal).join(", ") + "]";
  };
  return reader.readBlockStmts(reader.readArrowFn(f.arg(calls[0], 0)).body).map(st => {
    const call = f.w.slotA(st);
    return T.splitDefKey(f.target(call)).declPath + "(" + reader.readCallArgs(call).map(literal).join(", ") + ");\n";
  }).join("");
}
