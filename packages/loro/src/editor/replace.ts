import type { Change, Node } from "@lapisui/editor"
import { textBlock } from "./text.js"
import { commitEditor, placesIn } from "./mapping.js"
import { LoroMap, LoroText, type LoroDoc } from "../index.js"

function plain(node: Node): boolean {
  return textBlock(node) && (node.childCount === 0 ||
    (node.childCount === 1 && node.child(0).text !== null && !node.child(0).marks.length))
}

// Editor child indices are Loro list indices above a textblock. Only the last
// level groups text runs. For a plain replace the exact changed range
// is already known, even inside a hundred-thousand-character paragraph.
export function replacePlain(doc: LoroDoc, tr: Change): number {
  if (tr.steps.length !== 1 || doc.readOnly) return 0
  const step = tr.steps[0]
  if (step?.type !== "replace" || step.slice.openStart || step.slice.openEnd) return 0
  const from = tr.before.doc.resolve(step.from)
  const to = tr.before.doc.resolve(step.to)
  if (from.depth !== to.depth || from.start(from.depth) !== to.start(to.depth) || !plain(from.parent) || !plain(tr.doc.resolve(step.from).parent)) return 0
  let visits = 0
  let map = doc.getMap("doc")
  for (let level = 0; level < from.depth; level++) {
    visits++
    const list = map.getList("children"), at = placesIn(doc, list, tr.before.schema)
    const child = list.child(at ? at[from.index(level)]! : from.index(level))
    if (!(child instanceof LoroMap)) return 0
    map = child
  }
  const list = map.getList("children")
  if (list.length !== 1) return 0
  visits++
  const text = list.child(0)
  if (!(text instanceof LoroText)) return 0
  commitEditor(doc, slots => {
    const top = from.index(0)
    if (slots && top < slots.length) slots[top] = undefined
    if (step.to > step.from) text.delete(from.parentOffset, step.to - step.from)
    if (step.slice.content.length) text.insert(from.parentOffset, step.slice.content.map(n => n.text!).join(""))
  })
  return visits
}
