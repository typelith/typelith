// Web-only acceptance. contract/compare.mjs compares its trace with the native one.
import { readFileSync } from "node:fs"
import { verify } from "../contract/compare.mjs"

const rows = readFileSync(process.argv[2], "utf8")
  .trim()
  .split(/\r?\n/)
  .map(line => JSON.parse(line))
const checkpoints = verify(rows)
const walks = rows.reduce((sum, row) => sum + row.undoFirst.length + row.redoFirst.length, 0)
console.log(checkpoints, "checkpoints,", walks, "history samples")
