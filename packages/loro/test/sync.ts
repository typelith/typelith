// Run unchanged on each mounted backend. Mount owns the host and calls
// plugin.init through EditorOptions.plugins, as in an ordinary session.
import type { Commands, Doc, EditorView, Schema, Selection } from "../../lapis-editor/src/api/index.ts"
import { LoroDoc } from "@typelith/loro"
import { readEditor, remember, writeEditor, loroSyncPlugin, type SyncPlugin } from "@typelith/loro/editor"

export type Mount = (doc: Doc, plugin: SyncPlugin, selection: Selection) => EditorView

function check(ok: boolean, what: string): void {
  if (!ok) throw new Error(what)
}

export function exerciseSync(schema: Schema, commands: Commands, mount: Mount,
  measure: (action: () => void) => void): void {
  function trace(stage: string, doc: LoroDoc, node: Doc, selection?: Selection): void {
    check(readEditor(doc, schema)!.eq(node), stage)
    const anchor = selection?.type === "text" ? selection.anchor : -1
    const head = selection?.type === "text" ? selection.head : -1
    console.log(JSON.stringify({stage, anchor, head, tree: node.toJSON(), frontier: Array.from(doc.frontiers()),
      snapshot: Array.from(doc.export({mode: "snapshot"}))}))
  }
  function rich(insert: string): Doc {
    return schema.doc([
      schema.node("heading", {level: 2}, [schema.text("标题")]),
      schema.node("paragraph", {}, [
        schema.text("甲" + insert + "👩‍💻", [schema.mark("strong")]),
        schema.text("乙", [schema.mark("link", {href: "https://example.org"})]),
        schema.node("image", {src: "image.png"}, [], [schema.mark("em")])
      ])
    ])
  }
  function paragraph(value: string): Doc {
    return schema.doc([schema.node("paragraph", {}, value ? [schema.text(value)] : [])])
  }
  const a = new LoroDoc(1), b = new LoroDoc(2)
  const initial = rich("")
  writeEditor(a, initial, schema)
  trace("roundtrip", a, initial)
  const clock = a.version()
  b.import(a.export({mode: "snapshot"}))
  writeEditor(a, rich("左"), schema)
  writeEditor(b, rich("右"), schema)
  const da = a.export({mode: "update", from: clock})
  const db = b.export({mode: "update", from: clock})
  a.import(db)
  b.import(da)
  const merged = readEditor(a, schema)!
  check(merged.eq(readEditor(b, schema)!) && (merged.eq(rich("左右")) || merged.eq(rich("右左"))), "concurrent")
  trace("concurrent", a, merged)

  const reverse: Selection = {type: "text", anchor: 7, head: 2}
  const cursor: Selection = {type: "text", anchor: 1, head: 1}
  function open(doc: LoroDoc, node: Doc, selection: Selection) {
    const plugin = loroSyncPlugin(doc, () => 1000)
    const view = mount(node, plugin, selection)
    plugin.attach(view)
    return {view, plugin}
  }
  function paste(view: EditorView) {
    const tr = view.state.tr({origin: "paste", time: 500, closeHistory: true}).insertText("粘贴😀")
    check(view.dispatch(tr), "paste")
    return tr
  }
  const copy = new LoroDoc(5)
  copy.import(a.export({mode: "snapshot"}))
  const edit = open(copy, merged, reverse).view
  const pasted = paste(edit)
  trace("reverse", copy, edit.state.doc)
  const step = pasted.steps[0]!
  if (pasted.steps.length !== 1 || step.type !== "replace") throw new Error("expected one replacement")
  const inverse = edit.state.tr({origin: "command", time: 600})
  inverse.replace(step.from, step.to + pasted.doc.contentSize - merged.contentSize, merged.slice(step.from, step.to))
  check(edit.dispatch(inverse) && edit.state.doc.eq(merged), "inverse replacement")
  trace("inverse", copy, edit.state.doc)
  const reapply = edit.state.tr({origin: "command", time: 700})
  for (const change of pasted.steps) reapply.step(change)
  check(edit.dispatch(reapply) && edit.state.doc.eq(pasted.doc), "reapply replacement")
  trace("reapply", copy, edit.state.doc)
  // Keep the history assertion independent so a backend history regression
  // still yields all binary checkpoints and the long-input measurements.
  const historyErrors: string[] = []
  function receive(local: LoroDoc, peer: LoroDoc, view: EditorView) {
    peer.import(local.export({mode: "snapshot"}))
    const remote = view.state.tr({origin: "typing", time: 900}).insertText("远", 1).doc
    writeEditor(peer, remote, schema)
    const depth = view.state.undoDepth
    const events: string[] = []
    const off = local.subscribe(event => events.push(event))
    const update = peer.export({mode: "update", from: local.version()})
    local.import(update)
    local.import(update)
    off()
    check(events.join() === "import", "no echo or duplicate dispatch")
    check(view.state.doc.eq(remote), "remote dispatch")
    if (view.state.undoDepth !== depth) historyErrors.push("undoDepth " + depth + " -> " + view.state.undoDepth)
  }
  receive(copy, new LoroDoc(7), edit)
  trace("import", copy, edit.state.doc)
  edit.destroy()

  const long = paragraph("字".repeat(100000))
  const typing = new LoroDoc(6)
  writeEditor(typing, long, schema)
  check(readEditor(typing, schema)!.eq(long), "long document")
  const live = open(typing, long, cursor)
  for (let i = 0; i < 10; i++) {
    measure(() => {
      const tr = live.view.state.tr({origin: "composition", time: i + 1}).insertText("爱", 50001 + i)
      check(live.view.dispatch(tr), "composition")
    })
    check(live.plugin.visits === 2, "one block and one text child per key")
  }
  check(live.view.state.doc.eq(paragraph("字".repeat(50000) + "爱".repeat(10) + "字".repeat(50000))), "typed text")
  trace("typing", typing, live.view.state.doc)
  live.view.destroy()

  const first = new LoroDoc(3), second = new LoroDoc(4)
  const empty = paragraph("")
  writeEditor(first, empty, schema)
  const emptyClock = first.version(), emptyAt = first.frontiers()
  second.import(first.export({mode: "snapshot"}))
  writeEditor(first, paragraph("你"), schema)
  writeEditor(second, paragraph("好"), schema)
  const d1 = first.export({mode: "update", from: emptyClock})
  const d2 = second.export({mode: "update", from: emptyClock})
  first.import(d2)
  second.import(d1)
  const both = readEditor(first, schema)!
  check(both.eq(readEditor(second, schema)!) && both.child(0).contentSize === 2, "empty concurrent")
  const value = both.child(0).child(0).text!
  for (const emoji of ["😀", "😁"]) {
    const edited = paragraph(value[0] + emoji + value[1])
    writeEditor(first, edited, schema)
    check(readEditor(first, schema)!.eq(edited), "edit after concurrent insert and shared surrogate")
  }
  first.checkout(emptyAt)
  check(readEditor(first, schema)!.eq(empty), "checkout empty textblock")
  const frozen = open(first, empty, cursor).view
  check(!frozen.dispatch(frozen.state.tr({origin: "typing", time: 0}).insertText("x")), "checkout blocks edits")
  frozen.destroy()
  first.attach()
  first.revertTo(emptyAt)
  trace("restore", first, empty)

  const view = open(a, merged, reverse).view
  const replacement = paste(view).doc
  trace("paste", a, view.state.doc, view.state.selection)
  check(view.run(commands.undo) && view.state.doc.eq(merged), "undo")
  const sel = view.state.selection
  check(sel.type === "text" && sel.anchor === 7 && sel.head === 2, "undo restores reverse selection")
  trace("undo", a, view.state.doc, sel)
  check(view.run(commands.redo) && view.state.doc.eq(replacement), "redo restores pasted document")
  trace("redo", a, view.state.doc, view.state.selection)
  receive(a, b, view)
  trace("remote", a, view.state.doc, view.state.selection)
  view.destroy()

  const direction = new LoroDoc(8)
  writeEditor(direction, merged, schema)
  const selected = open(direction, merged, reverse).view
  receive(direction, new LoroDoc(9), selected)
  const mapped = selected.state.selection
  check(mapped.type === "text" && mapped.anchor === 8 && mapped.head === 3, "remote maps both endpoints")
  selected.destroy()
  // A block put before others takes their places out of the notes: the next key in one of them is written as any other key.
  const noted = new LoroDoc(10), three = schema.doc(["一", "二", "三"].map(s => schema.node("paragraph", {}, [schema.text(s)])))
  writeEditor(noted, three, schema)
  const after = open(noted, three, {type: "text", anchor: 2, head: 2})
  remember(noted, three, new WeakMap())
  after.view.dispatch(after.view.state.tr({origin: "command", time: 0}).replace(0, 0, {content: [{type: "paragraph"}], openStart: 0, openEnd: 0}))
  const last = after.view.state.doc.contentSize - 1
  after.view.dispatch(after.view.state.tr({origin: "typing", time: 0}).setSelection({type: "text", anchor: last, head: last}).insertText("四"))
  check(after.plugin.visits === 2 && readEditor(noted, schema)!.eq(after.view.state.doc), "a key after a block moved: " + after.plugin.visits)
  after.view.destroy()
  check(historyErrors.length === 0, "remote dispatch: " + historyErrors.join(", "))
  console.log("sync ok")
}
