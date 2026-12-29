import { LoroDoc } from "@typelith/loro"

function check(ok: boolean, message: string): void {
  if (!ok) throw new Error(message)
}
const a = new LoroDoc()
const b = new LoroDoc()
const events: string[] = []
const off = a.subscribe(change => { events.push(change) })
const text = a.getText("body")
text.insert(0, "我👨‍👩‍👧‍👦爱")
text.mark({start: 1, end: text.length - 1}, "strong", {})
const base = a.version()
b.import(a.export({mode: "snapshot"}))
const at = a.frontiers()
text.insert(0, "你")
b.getText("body").insert(0, "她")
const da = a.export({mode: "update", from: base})
const db = b.export({mode: "update", from: base})
a.import(db)
b.import(da)
a.import(db)
check(text.toString() === b.getText("body").toString() && text.length === 15, "peer convergence")
a.checkout(at)
check(text.toDelta()[1]!.insert === "👨‍👩‍👧‍👦", "UTF-16 marks")
a.attach()
off()
a.revertTo(at)
check(text.toString() === "我👨‍👩‍👧‍👦爱", "restore")
check(events.join(",") === "local,local,import,checkout,checkout", "subscriptions")
const tree = a.getTree("outline")
const root = tree.create()
tree.meta(root).set("name", "文稿")
check(tree.meta(root).get("name") === "文稿", "tree")
const list = a.getList("tags")
list.insert(0, "a/b")
check(list.get(0) === "a/b", "list")
console.log("loro ok")

import { LoroStore, type Projection } from "@typelith/loro/store"

function projection(doc: LoroDoc): Projection {
  return {title: "题目", body: doc.getText("body").toString(), tags: ["a/b", "a/b"]}
}

const store = new LoroStore("history.db", 3)
if (store.list().length === 0) {
  const doc = new LoroDoc()
  doc.getText("body").insert(0, "第一版")
  const para = doc.getMap("doc").ensureList("children").insertMap(0)
  para.set("nodeName", "paragraph")
  para.ensureMap("attributes").set("id", "test")
  const run = para.ensureList("children").insertText(0)
  run.insert(0, "👩‍💻")
  run.mark({start: 0, end: 5}, "strong", {})
  const draft = store.create("1", "doc", doc, projection(doc))
  doc.getText("body").insert(3, "追加内容%_")
  check(draft.save(projection(doc)) === 2, "append")
  console.log("append durable")
  // Parent terminates this process before the next snapshot.
  await new Promise<void>(resolve => setTimeout(resolve, 15000))
  throw new Error("Expected parent to terminate writer")
}

const draft = store.open("1")
check(draft.doc.getText("body").toString() === "第一版追加内容%_", "recover append")
check(store.search("追加内").length === 1 && store.search("内容").length === 1, "CJK")
check(store.search("%_").length === 1 && store.search("_%").length === 0, "LIKE escaping")
check(store.tags("1").join() === "a/b", "unique tags")
const stale = store.open("1")
draft.doc.getText("body").insert(0, "新")
let failed = false
try { draft.save({title: "rollback", body: "bad", tags: ["bad"]}) } catch { failed = true }
check(failed && store.versions("1").length === 2 && store.tags("1").join() === "a/b", "rollback")
draft.save(projection(draft.doc))
check(store.open("1").doc.getText("body").toString() === "新第一版追加内容%_", "retry")
let rejected = false
try { stale.save(projection(stale.doc)) } catch { rejected = true }
check(rejected, "reject stale save")
check(store.versions("1").length === 3, "versions")
const first = store.checkout("1", 1)
check(first.readOnly && first.getText("body").toString() === "第一版", "past")
rejected = false
try { first.getText("body").insert(0, "!") } catch { rejected = true }
check(rejected, "read only")
const restored = store.restore("1", 1, projection)
check(restored.doc.getText("body").toString() === "第一版", "forward restore")
restored.compact()
const frames: string[] = []
store.replay("1", (seq, view) => {
  check(view.readOnly && seq === frames.length + 1, "ordered replay")
  frames.push(view.getText("body").toString())
})
check(frames.join("|") === "第一版|第一版追加内容%_|新第一版追加内容%_|第一版", "history intact")
check(store.search("追加内").length === 0, "restored index")
store.pin("1", true)
store.trash("1", true)
check(store.list(true)[0]!.pinned && store.search("第一版").length === 0, "trash")
store.trash("1", false)
console.log(store.trigram ? "fts5 trigram" : "like")
store.close()
console.log("store ok")

// The parent seeded a database whose FTS table used the portable fallback.
const fallback = new LoroStore("fallback.db")
check(!fallback.trigram, "existing portable index")
fallback.create("2", "memo", new LoroDoc(), {title: "文稿库", body: "100%_内容", tags: []})
check(fallback.search("文稿库").length === 1 && fallback.search("0%_").length === 1, "portable search")
check(fallback.search("%%%").length === 0 && fallback.search("_%%").length === 0, "literal wildcards")
const old = fallback.open("2")
check(fallback.discard(fallback.open("2")), "discard first creation")
const replacement = new LoroDoc()
replacement.getText("body").insert(0, "新文稿")
fallback.create("2", "memo", replacement, projection(replacement))
check(!fallback.current(old) && fallback.current(fallback.open("2")), "current checks the document creation")
check(!fallback.discard(old) && fallback.versions("2").length === 1 && fallback.search("新文稿").length === 1, "stale discard")
fallback.close()

const interop = new LoroStore("history.db")
check(interop.open("web").doc.getText("body").toString() === "网页更新👨‍👩‍👧‍👦", "Web snapshot + incremental update")
check(interop.checkout("web", 1).getText("body").toString() === "网页👨‍👩‍👧‍👦", "Web frontiers")
interop.close()

const timed = new LoroStore("autosave.db")
const live = new LoroDoc()
live.getText("body").insert(0, "初")
const session = timed.create("timed", "memo", live, projection(live))
for (let i = 0; i < 4; i++) {
  if (i === 2) session.endGroup()
  live.getText("body").insert(0, "改")
  session.noteEdit(1000 + i) // the edit time, not the wall clock: a busy machine may take a second between two saves
  session.save(projection(live), true)
}
check(timed.versions("timed").map(row => row.continuedFrom ?? 0).join() === "0,0,2,0,4", "automatic edges")
check(timed.history("timed").map(row => row.seq).join() === "1,3,5", "history retains endpoints")
session.save(projection(live))
session.save(projection(live), true)
check(timed.history("timed").map(row => row.seq).join() === "1,3,5,6,7", "explicit boundary")
rejected = false
try { timed.restore("timed", 1, projection, 6) } catch { rejected = true }
check(rejected && timed.versions("timed").length === 7, "stale restore")
timed.restore("timed", 1, projection, 7)
check(timed.versions("timed").length === 8 && timed.open("timed").doc.getText("body").toString() === "初", "append restore")
const burst = timed.open("timed")
burst.noteEdit(1000)
burst.save(projection(burst.doc), true)
for (let at = 1400; at < 3400; at += 200) {
  burst.doc.getText("body").insert(0, "续")
  burst.noteEdit(at)
}
burst.save(projection(burst.doc), true)
burst.noteEdit(4200)
burst.save(projection(burst.doc), true)
timed.close()
const reopened = new LoroStore("autosave.db")
check(reopened.history("timed").map(row => row.seq).join() === "1,3,5,6,7,8,10,11", "burst and idle after reopen")
check(reopened.versions("timed")[9]!.continuedFrom === 9, "burst edge")
reopened.close()
