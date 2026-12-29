// The tests' database: `@typelith/db/sqlite` is node:sqlite here (sqlite-driver.mjs), from the next import on.
import { registerHooks } from "node:module"

registerHooks({
  resolve(id, ctx, next) {
    if (id === "@typelith/db/sqlite") return next(new URL("./sqlite-driver.mjs", import.meta.url).href, ctx)
    return next(id, ctx)
  },
})
