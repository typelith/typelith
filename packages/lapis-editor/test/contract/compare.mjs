import { readFileSync } from "node:fs"
import { scenarios } from "./scenarios.ts"

export function difference(a, b, path = "$") {
  if (Object.is(a, b)) return
  if (a && b && typeof a === "object" && typeof b === "object" && Array.isArray(a) === Array.isArray(b)) {
    const keys = Array.isArray(a)
      ? Array.from({ length: Math.max(a.length, b.length) }, (_, i) => i)
      : [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()
    for (const key of keys) {
      const child = path + (Array.isArray(a) ? "[" + key + "]" : "." + key)
      if (!Object.hasOwn(a, key) || !Object.hasOwn(b, key))
        return { path: child, left: a[key], right: b[key] }
      const diff = difference(a[key], b[key], child)
      if (diff) return diff
    }
    return
  }
  return { path, left: a, right: b }
}

export function compare(web, native) {
  if (!Array.isArray(native)) throw new Error("missing native trace")
  return verify(web, native)
}

export function verify(web, native) {
  let n = 0
  for (const s of scenarios()) {
    const documents = [s.doc]
    for (const [checkpoint, row] of s.rows.entries()) {
      const { undoDepth, redoDepth, doc } = row.expect
      documents.length = undoDepth + redoDepth + 1
      documents[undoDepth] = doc
      // The fixture explicitly specifies the post-remote undo result.
      if (row.action.type === "remote") documents[0] = s.rows[checkpoint + 1].expect.doc
      function check(a, b, label) {
        const diff = difference(a, b)
        if (diff)
          throw new Error(
            JSON.stringify({
              scenario: s.name,
              checkpoint,
              label,
              ...diff,
              prefix: s.rows.slice(0, checkpoint + 1).map(({ action, delay }) => ({ action, delay })),
            }),
          )
      }
      const trace = web[n]
      if (native) check(trace, native[n], "web/native")
      check(
        { scenario: s.name, checkpoint, sample: row.expect },
        { scenario: trace?.scenario, checkpoint: trace?.checkpoint, sample: trace?.sample },
        "expected/actual",
      )
      for (const order of ["undoFirst", "redoFirst"]) {
        let current = row.action.type === "destroy" ? s.rows[checkpoint - 1].expect : row.expect,
          index = 0
        if (current.composing) {
          check({ ...current, consumed: false }, trace[order]?.[index++], order + ".imeBlocked")
          current = { ...current, composing: false }
          check(current, trace[order]?.[index++], order + ".cancel")
        }
        for (const undo of [order === "undoFirst", order === "redoFirst"]) {
          const count = undo ? current.undoDepth : current.redoDepth
          for (let i = 0; i <= count; i++) {
            const label = order + "[" + index + "]"
            const next = trace[order]?.[index++]
            if (i === count) check({ ...current, consumed: false, commits: [], clipboard: null }, next, label)
            else {
              const delta = undo ? -1 : 1
              check(
                [true, current.undoDepth + delta, current.redoDepth - delta, 1],
                [next?.consumed, next?.undoDepth, next?.redoDepth, next?.commits.length],
                label,
              )
              check(documents[next.undoDepth], next.doc, label + ".doc")
              check(next.doc, next.commits[0].doc, label)
              check(true, next.commits[0].steps.length > 0, label + ".steps")
              if (s.name === "ime") check(undo ? s.rows[3].expect : s.rows[2].expect, next, label)
            }
            current = next
          }
        }
        check(index, trace[order].length, order)
      }
      n++
    }
  }
  if (web.length !== n || (native && native.length !== n)) throw new Error("extra checkpoints after " + n)
  return n
}

if (import.meta.main) {
  const read = path =>
    readFileSync(path, "utf8")
      .trim()
      .split(/\r?\n/)
      .map(line => JSON.parse(line))
  console.log(compare(read(process.argv[2]), read(process.argv[3])), "checkpoints matched")
}
