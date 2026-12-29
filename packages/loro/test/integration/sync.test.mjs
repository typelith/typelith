import { test } from "node:test"
import { run, decode } from "../compare.mjs"

test("mounted Web editor sync and all binary checkpoints", () => {
  decode(run("sync"), "sync")
})
