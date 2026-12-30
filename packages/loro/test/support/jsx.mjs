import { registerHooks } from "node:module"
import { fileURLToPath } from "node:url"
import { existsSync, readFileSync } from "node:fs"
import "../../../host-node/src/ts-loader.mjs"
const { transform } = await import("../../../lapis-compiler/src/transform.ts")

registerHooks({
  resolve(id, ctx, next) {
    if (id === "@lapisui/core/compiler-runtime")
      return next(new URL("../../../lapis/src/compiler-runtime-web.ts", import.meta.url).href, ctx)
    if (id.startsWith(".") && id.endsWith(".js")) {
      const file = new URL(id.slice(0, -3) + ".tsx", ctx.parentURL)
      if (existsSync(file)) return next(file.href, ctx)
    }
    return next(id, ctx)
  },
  load(url, ctx, next) {
    if (!url.endsWith(".tsx")) return next(url, ctx)
    const file = fileURLToPath(url)
    const { code } = transform({ file, text: readFileSync(file, "utf8") })
    return { format: "module", source: code, shortCircuit: true }
  },
})
