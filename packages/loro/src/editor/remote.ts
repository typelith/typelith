import type { Doc, Node, NodeJSON, State, Transaction } from "@lapisui/editor"
import { textBlock, difference, equal } from "./text.js"

function textOnly(node: Node): string | null {
  let result = ""
  for (let i = 0; i < node.childCount; i++) {
    const text = node.child(i).text
    if (text === null) return null
    result += text
  }
  return result
}

// Keep marks out of the replacement map. Formatting alone must not move
// selection endpoints or erase the associated local undo range.
function updateText(tr: Transaction, start: number, before: Node, after: Node): boolean {
  const old = textOnly(before), next = textOnly(after)
  if (old === null || next === null) return false
  if (old !== next) {
    const range = difference(old, next)
    const content: NodeJSON[] = []
    if (range.start < range.b) content.push({type: "text", text: next.slice(range.start, range.b)})
    tr.replace(start + range.start, start + range.a, {content, openStart: 0, openEnd: 0})
  }
  const actual = tr.doc.resolve(start).parent
  let i = 0, j = 0, left = start, right = start, from = start
  while (from < start + next.length) {
    if (left === from) left += actual.child(i++).nodeSize
    if (right === from) right += after.child(j++).nodeSize
    const a = actual.child(i - 1).marks, b = after.child(j - 1).marks
    const to = Math.min(left, right)
    for (const m of a) if (!b.some(n => equal(m, n))) tr.removeMark(from, to, m)
    for (const m of b) if (!a.some(n => equal(m, n))) tr.addMark(from, to, m)
    from = to
  }
  return true
}

function updateChildren(tr: Transaction, start: number, before: Node, after: Node): void {
  if (textBlock(before) && updateText(tr, start, before, after)) return
  let left = 0, a = before.childCount, b = after.childCount
  let from = start, to = start + before.contentSize
  while (left < a && left < b && before.child(left).eq(after.child(left))) {
    from += before.child(left++).nodeSize
  }
  while (left < a && left < b && before.child(a - 1).eq(after.child(b - 1))) {
    to -= before.child(--a).nodeSize
    b--
  }
  // Children that stayed as they were divide the change, so each stretch between two of them is compared by itself. From right to
  // left, so positions remain valid.
  let i1 = a, j1 = b
  for (const [i, j] of [...kept(before, after, left, a, b).reverse(), [left - 1, left - 1] as const]) {
    let size = 0
    for (let k = i + 1; k < i1; k++) size += before.child(k).nodeSize
    updateRun(tr, to - size, to, before, after, i + 1, i1, j + 1, j1)
    to -= size + (i >= left ? before.child(i).nodeSize : 0)
    i1 = i
    j1 = j
  }
}

/** The longest run of equal children, as pairs of indices. */
function kept(before: Node, after: Node, left: number, a: number, b: number): [number, number][] {
  const n = a - left, m = b - left
  // A very large change is not worth the table.
  if (!n || !m || n * m > 1e6) return []
  const width = m + 1, length = new Int32Array((n + 1) * width)
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      length[i * width + j] = before.child(left + i).eq(after.child(left + j))
        ? length[(i + 1) * width + j + 1]! + 1
        : Math.max(length[(i + 1) * width + j]!, length[i * width + j + 1]!)
  const out: [number, number][] = []
  for (let i = 0, j = 0; i < n && j < m;) {
    if (before.child(left + i).eq(after.child(left + j))) out.push([left + i++, left + j++])
    else if (length[(i + 1) * width + j]! >= length[i * width + j + 1]!) i++
    else j++
  }
  return out
}

/** `before`'s children `first..a`, between `from` and `to`, become `after`'s `start..b`. */
function updateRun(tr: Transaction, from: number, to: number, before: Node, after: Node, first: number, a: number, start: number, b: number): void {
  // Walk equal-shaped subtrees from right to left so positions remain valid.
  if (a - first === b - start) {
    for (let i = a - 1; i >= first; i--) {
      const old = before.child(i), next = after.child(i - first + start)
      const pos = to - old.nodeSize
      if (!old.eq(next)) {
        const names = Object.keys({...old.attrs, ...next.attrs})
        if (old.text !== null && next.text !== null && equal(old.marks, next.marks)) {
          const range = difference(old.text, next.text)
          const content: NodeJSON[] = []
          if (range.start < range.b) content.push({...next.toJSON(), text: next.text.slice(range.start, range.b)})
          tr.replace(pos + range.start, pos + range.a, {content, openStart: 0, openEnd: 0})
        } else if (old.type !== next.type || old.text !== null || !equal(old.marks, next.marks) ||
          // Only declared optional attributes can be added or removed by an invertible attr step.
          names.some(name => !old.spec.attrs?.[name]?.optional && Object.hasOwn(old.attrs, name) !== Object.hasOwn(next.attrs, name)) ||
          // Changing columns row by row would transiently create a ragged table.
          (old.type === "table" && old.child(0).childCount !== next.child(0).childCount)) {
          tr.replace(pos, to, {content: [next.toJSON()], openStart: 0, openEnd: 0})
        } else {
          for (const name of names) {
            if (old.attrs[name] !== next.attrs[name]) tr.step({type: "attr", pos, name, value: next.attrs[name] ?? null})
          }
          if (old.spec.content) updateChildren(tr, pos + 1, old, next)
        }
      }
      to = pos
    }
    return
  }
  const content: NodeJSON[] = []
  for (let i = start; i < b; i++) content.push(after.child(i).toJSON())
  tr.replace(from, to, {content, openStart: 0, openEnd: 0})
}

export function remote(state: State, next: Doc, time: number): Transaction {
  const tr = state.tr({origin: "remote", time, addToHistory: false})
  updateChildren(tr, 0, state.doc, next)
  if (!tr.doc.eq(next)) throw new Error("Remote document mismatch")
  return tr.setSelection(tr.mapping.mapSelection(state.selection))
}
