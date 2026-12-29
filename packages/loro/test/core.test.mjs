import { test } from "node:test"
import { decode, run } from "./compare.mjs"
import assert from "node:assert/strict"
import { LoroDoc } from "@typelith/loro"

test("WASM decodes kernel snapshots, deltas and restoration frontiers", () => {
  const results = decode(run("core"), "core").map(JSON.parse)
  const text = r => r.doc.doc.children[0].children[0]
  assert.equal(text(results[0]), "甲👩‍💻乙")
  assert.equal(text(results[2]), "甲👩‍💻乙")
  assert.match(text(results[1]), /^甲(左右|右左)👩‍💻乙$/)
  assert.notDeepEqual(results[0].ids, results[2].ids)
})

test("version changes finish composition before import and allow rejection", () => {
  const a = new LoroDoc(10), b = new LoroDoc(11)
  const events = []
  a.subscribe(change => events.push(change))
  b.getText("body").insert(0,"远")
  const snapshot = b.export({mode:"snapshot"})
  const cancel = a.beforeVersionChange(() => { throw new Error("composing") })
  assert.throws(() => a.import(snapshot), /composing/)
  assert.equal(a.getText("body").length, 0)
  cancel()
  a.beforeVersionChange(() => a.getText("body").insert(0,"你"))
  a.import(snapshot)
  assert.equal(a.getText("body").length, 2)
  assert.deepEqual(events, ["local", "import"])
})

test("an import says what it still waits for, and a bad root name throws", () => {
  const a = new LoroDoc(20), b = new LoroDoc(21)
  a.getText("body").insert(0, "一")
  const first = a.export({mode:"snapshot"}), from = a.version()
  a.getText("body").insert(1, "二")
  const second = a.export({mode:"update", from})
  assert.deepEqual(b.import(second), {pending: true})
  assert.deepEqual(b.import(first), {pending: false})
  assert.equal(b.getText("body").toString(), "一二")
  for (const name of ["", "notes/1", "a\0"]) assert.throws(() => b.getMap(name), /root name/)
})
