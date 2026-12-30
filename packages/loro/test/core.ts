import { LoroDoc, LoroText } from "@typelith/loro"

// Kernel-only exchange. No editor, SQLite or UI dependencies.
function check(value: boolean, label: string): void {
  if (!value) throw new Error(label)
}

function checkpoint(stage: string, doc: LoroDoc): void {
  console.log(JSON.stringify({stage, frontier: Array.from(doc.frontiers()),
    snapshot: Array.from(doc.export({mode: "snapshot"}))}))
}

const a = new LoroDoc(1), b = new LoroDoc(2)
const root = a.getMap("doc")
root.set("nodeName", "doc")
root.set("schemaVersion", 1)
root.ensureMap("attributes")
const block = root.ensureList("children").insertMap(0)
block.set("nodeName", "paragraph")
block.ensureMap("attributes")
const run = block.ensureList("children").insertText(0)
run.insert(0, "甲👩‍💻乙")
run.mark({start: 1, end: 6}, "strong", {})
const clock = a.version(), at = a.frontiers()
checkpoint("initial", a)
b.import(a.export({mode: "snapshot"}))
const other = b.getMap("doc").getList("children").child(0)
if (other instanceof LoroText) throw new Error("missing paragraph")
const text = other.getList("children").child(0)
if (!(text instanceof LoroText)) throw new Error("missing text")
check(text.toDelta()[1]!.insert === "👩‍💻", "UTF-16 marks")
text.insert(1, "左")
run.insert(1, "右")
const da = a.export({mode: "update", from: clock})
const db = b.export({mode: "update", from: clock})
a.import(db)
b.import(da)
check(run.toString() === text.toString() && run.length === 9, "concurrent insertions")
checkpoint("merged", a)
a.revertTo(at)
check(run.toString() === "甲👩‍💻乙", "restore")
checkpoint("restored", a)

// an update that comes before the one it builds on waits for it, and the import says so
const early = new LoroDoc(3), late = new LoroDoc(4)
early.getText("body").insert(0, "一")
const first = early.export({mode: "snapshot"}), from = early.version()
early.getText("body").insert(1, "二")
check(late.import(early.export({mode: "update", from})).pending, "an import that waits")
check(!late.import(first).pending, "an import that waits for nothing")
check(late.getText("body").toString() === "一二", "what waited is applied")
