// Child of store.test.mjs: saves until it is killed, naming each save after it returned.
import "../support/source.mjs"
import { writeSync } from "node:fs"
import "../support/db.mjs"

const { LoroDoc } = await import("@typelith/loro")
const { LoroStore } = await import("@typelith/loro/store")
const store = new LoroStore(process.argv[2], 8)
const body = { title: "题", body: "江南春早。".repeat(2000), tags: [] }
const draft = store.list().length ? store.open("1") : store.create("1", "doc", new LoroDoc(), body)
const map = draft.doc.getMap("m")
for (let n = Number(map.get("n") ?? 0) + 1; ; n++) {
  map.set("n", n)
  draft.save(body, n % 5 !== 0)
  writeSync(1, n + "\n")
}
