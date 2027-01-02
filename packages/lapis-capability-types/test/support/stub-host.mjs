import "../../../host-node/src/ts-loader.mjs";
import "./dbus-shim.mjs";
import { registerHooks } from "node:module";

/**
 * Imports a fresh copy of the host module at `url` with its platform boundary replaced: `stubs` maps an import specifier of that module
 * to the source of the module it gets instead, in which `state` is the caller's object, or to `true` for a part of the host whose own
 * imports are replaced as well. Everything else is the real code.
 */
export async function importWithStubs(url, stubs, state) {
  const id = crypto.randomUUID(), fresh = new URL(url);
  fresh.search = "?stub=" + id;
  (globalThis.__lithStubState ??= {})[id] = state;
  const parts = new Set([fresh.href]);
  const hook = registerHooks({ resolve(specifier, context, next) {
    if (!parts.has(context.parentURL) || !Object.hasOwn(stubs, specifier)) return next(specifier, context);
    if (stubs[specifier] === true) {
      const resolved = specifier.startsWith(".")
        ? new URL(specifier.replace(/\.js$/, ".ts"), context.parentURL).href
        : next(specifier, context).url;
      const part = resolved + fresh.search;
      parts.add(part);
      return { url: part, shortCircuit: true };
    }
    return { url: "data:text/javascript," + encodeURIComponent(`const state = globalThis.__lithStubState["${id}"];\n${stubs[specifier]}`), shortCircuit: true };
  } });
  try { return await import(fresh.href); } finally { hook.deregister(); }
}
