import assert from "node:assert/strict"
import test from "node:test"
import { Autosave } from "../src/store/autosave.ts"

test("400ms idle, 2s continuous typing, failed save and switch barrier", t => {
  t.mock.timers.enable({apis:["setTimeout", "Date"], now:1000})
  const tick = ms => t.mock.timers.tick(ms)
  const saves = [], errors = []
  let fail = false
  const draft = {
    noteEdit(at) { assert.equal(at, Date.now()) },
    save(value, auto) {
      if (fail) throw new Error("disk full")
      saves.push([value, auto])
    },
    endGroup() { saves.push("end") },
    assertCurrent() { throw new Error("stale") }
  }
  const timer = new Autosave(draft, () => Date.now(), error => errors.push(error.message))
  timer.changed()
  tick(399)
  assert.deepEqual(saves, [])
  tick(1)
  for (let i = 0; i < 10; i++) {
    timer.changed()
    tick(200)
  }
  assert.deepEqual(saves, [[1400,true],[3400,true]])
  fail = true
  timer.changed()
  tick(400)
  assert.deepEqual(errors, ["disk full"])
  assert.throws(() => timer.flush(), /disk full/)
  assert.equal(timer.dirty, true)
  // long after a failure, the next edits debounce again instead of each writing at once
  tick(3000)
  timer.changed()
  timer.changed()
  tick(399)
  assert.equal(errors.length, 1)
  fail = false
  timer.flush()
  assert.equal(timer.dirty, false)
  assert.deepEqual(saves.slice(-2), [[7199,false],"end"])
  assert.throws(() => timer.flush(), /stale/)
})
