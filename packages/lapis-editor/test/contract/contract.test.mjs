import { test } from "node:test"
import assert from "node:assert/strict"
import { difference, compare } from "./compare.mjs"
import { scenarios } from "./scenarios.ts"
import { Clock } from "./protocol.ts"

test("old corpus and fixed composition", () => {
  const [s, ime] = scenarios()
  assert.equal(s.rows.length, 20)
  assert.equal(s.rows[16].expect.clipboard.text, "你é\n\n北京\n\n東")
  assert.equal(s.rows[16].expect.clipboard.slice.openEnd, 1)
  assert.deepEqual(
    ime.rows.slice(0, 2).map(r => r.expect.commits),
    [[], []],
  )
  const clock = new Clock()
  const before = clock.now()
  clock.advance(500)
  assert.equal(clock.now() - before, 500)
})
test("compare rejects missing traces, direction loss, reordered steps and empty stored marks", () => {
  assert.throws(() => compare([], []), /prefix/)
  assert.equal(difference({ a: 1, b: 2 }, { b: 2, a: 1 }), undefined)
  assert.equal(difference({ anchor: 4, head: 1 }, { anchor: 1, head: 4 }).path, "$.anchor")
  assert.equal(difference([{ from: 3 }, { from: 1 }], [{ from: 1 }, { from: 3 }]).path, "$[0].from")
  assert.ok(difference(null, []))
})
