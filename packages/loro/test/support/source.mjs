// Node runs the sources of the editor and of Lapis: decorated TypeScript, JSX, and their "typelith" entries.
import "../../../host-node/src/ts-loader.mjs"
import { transpile } from "../../../../tools/lib/typescript.mjs"
import { registerHooks } from "node:module"
import { readFileSync } from "node:fs"

const sources = ["lapis", "lapis-primitives"].map(name => new URL("../../../" + name + "/src/", import.meta.url).href)
const editor = new URL("../../../lapis-editor/package.json", import.meta.url).href
registerHooks({
  load(url, ctx, next) {
    // Lapis uses parameter properties, which Node's default strip-only mode rejects.
    if (!url.endsWith(".ts") || !sources.some(dir => url.startsWith(dir))) return next(url, ctx)
    return { format: "module", source: transpile(readFileSync(new URL(url), "utf8")).outputText, shortCircuit: true }
  },
  resolve(name, ctx, next) {
    if (name === "@lapisui/editor" || name.startsWith("@lapisui/editor/")) return next(name, { ...ctx, parentURL: editor })
    return next(name, { ...ctx, conditions: ["typelith", ...ctx.conditions] })
  },
})
await import("./jsx.mjs")
