import { defaultBlockType } from "../api/structure.ts"
import { commands } from "./commands.ts"
import { historySize, updateHistory, type History } from "./history.ts"
import { MapChain, spans } from "./mapping.ts"
import type {
  Change,
  Doc,
  Mark,
  Meta,
  NodeJSON,
  Position,
  Schema,
  Selection,
  Slice,
  State,
  Step,
  Transaction,
} from "../api/index.ts"
import { children, common, empty, inline, range, requiredAt, requireValid, sameMark, textblock, tree } from "./model.ts"
import { apply, bounds, closed, cursor, invert, isSurrogateSplit, near, size } from "./transform.ts"

function normalizeSelection(doc: Doc, sel: Selection): Selection {
  valid(doc, sel)
  if (sel.type !== "text") return sel
  const ra = doc.resolve(sel.anchor), rh = doc.resolve(sel.head)
  const splitA = isSurrogateSplit(ra.parent, ra.parentOffset)
  const splitH = isSurrogateSplit(rh.parent, rh.parentOffset)
  if (!splitA && !splitH) return sel
  if (sel.anchor === sel.head) {
    const snapped = sel.anchor + 1
    return { ...sel, anchor: snapped, head: snapped }
  }
  const forward = sel.anchor < sel.head
  const anchor = splitA ? sel.anchor + (forward ? -1 : 1) : sel.anchor
  const head = splitH ? sel.head + (forward ? 1 : -1) : sel.head
  return { ...sel, anchor, head }
}

function valid(doc: Doc, sel: Selection) {
  if (sel.type === "text") {
    for (const p of [sel.anchor, sel.head]) requireValid(textblock(doc.resolve(p).parent), "text position")
  } else if (sel.type === "node") bounds(doc, sel)
  else requireValid(sel.type === "all", "selection")
  let last = -1
  if (sel.type !== "all" && sel.blocks)
    for (const pos of sel.blocks) {
      const node = doc.nodeAt(pos)
      requireValid(pos > last && node && node.text === null, "selected block")
      last = pos
    }
}
function freeze<T>(item: T): T {
  if (item && typeof item === "object") {
    for (const value of Object.values(item)) freeze(value)
    Object.freeze<object>(item)
  }
  return item
}
export class Builder implements Transaction {
  readonly before: EditorState
  readonly meta: Meta
  readonly steps: Step[] = []
  readonly inverses: Step[] = []
  mapping: MapChain
  doc: Doc
  selection: Selection
  storedMarks: readonly Mark[] | null
  failed = false
  private sealed = false
  constructor(before: EditorState, meta: Meta) {
    this.before = before
    this.meta = Object.freeze({ ...meta })
    this.doc = before.doc
    this.selection = before.selection
    this.storedMarks = before.storedMarks
    this.mapping = new MapChain(this.doc)
  }
  step(s: Step): this {
    requireValid(!this.failed, "invalid transaction")
    this.failed = true
    const doc = apply(this.doc, s)
    const group = spans(this.before.schema, s)
    const next = new MapChain(doc, [group])
    const selection = next.mapSelection(this.selection)
    this.inverses.unshift(invert(this.doc, s))
    this.steps.push(freeze(s))
    this.doc = doc
    this.selection = selection
    this.storedMarks = null
    this.mapping = new MapChain(doc, [...this.mapping.groups, group])
    this.failed = false
    return this
  }
  replace(from: number, to: number, slice: Slice) {
    return this.step({ type: "replace", from, to, slice, structure: false })
  }
  delete(from: number, to: number) {
    return this.replace(from, to, empty)
  }
  /** An operation of several parts that fails, wherever it does, leaves nothing that can be dispatched. */
  private whole(run: () => void): this {
    try {
      run()
      return this
    } catch (error) {
      if (!this.sealed) this.failed = true
      throw error
    }
  }
  replaceSelection(slice: Slice): this {
    return this.whole(() => this.replaceSelected(slice))
  }
  private replaceSelected(slice: Slice): this {
    let [from, to] = bounds(this.doc, this.selection)
    const a = this.doc.resolve(from),
      b = this.doc.resolve(to),
      schema = this.before.schema
    const first = slice.content[0]
    let value = slice
    if (from === 0 && to === this.doc.contentSize) {
      if (!first || inline(schema.fromJSON(first))) {
        value = closed([
          schema
            .node(
              defaultBlockType(schema),
              {},
              slice.content.map(n => schema.fromJSON(n)),
            )
            .toJSON(),
        ])
      } else value = closed(slice.content)
    } else if (textblock(a.parent) && textblock(b.parent)) {
      if (
        first &&
        !slice.openStart &&
        !slice.openEnd &&
        !inline(schema.fromJSON(first))
      ) {
        let left = a.parentOffset > 0,
          right = b.parentOffset < b.parent.contentSize
        // Keep an empty edge textblock when the container needs it, e.g. a
        // list item that must start with a paragraph.
        if ((!left || !right) && a.parent === b.parent && a.depth > 0) {
          const container = a.node(a.depth - 1), index = a.index(a.depth - 1)
          const nodes = slice.content.map(n => schema.fromJSON(n))
          try {
            schema.node(container.type, container.attrs, [...children(container, 0, index), ...(left ? [a.parent] : []),
              ...nodes, ...(right ? [a.parent] : []), ...children(container, index + 1)], container.marks)
          } catch (e) {
            if (!(e instanceof RangeError)) throw e
            left = right = true
          }
        }
        const list = [...slice.content]
        if (left) list.unshift(tree(a.parent).json([]))
        else from--
        if (right) list.push(tree(b.parent).json([]))
        else to++
        value = { content: list, openStart: left ? 1 : 0, openEnd: right ? 1 : 0 }
      } else if (slice.openStart > a.depth || slice.openEnd > b.depth) {
        let { content, openStart, openEnd } = slice
        while (content.length === 1 && openStart && openEnd) {
          content = requiredAt(content, 0).content ?? []
          openStart--
          openEnd--
        }
        value = { content, openStart, openEnd }
      }
    }
    // Keep both container paths for an inline edit across unlike depths.
    // A flat splice would join e.g. a list item directly to the document.
    const shared = common(a, b)
    if (
      a.depth !== b.depth &&
      !value.openStart &&
      !value.openEnd &&
      textblock(a.parent) &&
      textblock(b.parent) &&
      value.content.every(n => inline(schema.fromJSON(n)))
    ) {
      function edge(p: Position, body: readonly NodeJSON[]) {
        let node = tree(p.parent).json(body)
        for (let i = p.depth - 1; i > shared; i--) node = tree(p.node(i)).json([node])
        return node
      }
      const caret = from + size(schema, value)
      this.replace(from, to, {
        content: [edge(a, value.content), edge(b, [])],
        openStart: a.depth - shared,
        openEnd: b.depth - shared,
      })
      return this.setSelection(cursor(caret))
    }
    this.replace(from, to, value)
    return this.setSelection(near(this.doc, from + size(schema, value)))
  }
  insertText(text: string, from?: number, to?: number): this {
    return this.whole(() => this.insertAt(text, from, to))
  }
  private insertAt(text: string, from?: number, to?: number): this {
    const [start, end] = bounds(this.doc, this.selection)
    const a = from ?? start,
      b = to ?? (from === undefined ? end : a)
    const p = this.doc.resolve(a)
    const marks = (this.storedMarks ?? p.marks()).filter(
      m => !p.parent.spec.marks || p.parent.spec.marks.includes(m.type),
    )
    const value = text ? closed([this.before.schema.text(text, marks).toJSON()]) : empty
    if (from === undefined) return this.replaceSelection(value)
    this.replace(a, b, value)
    if (
      this.selection.type === "text" &&
      (this.selection.anchor !== this.selection.head || (start === a && end === a && b > a))
    )
      this.setSelection(near(this.doc, a + text.length))
    return this
  }
  private markRange(from: number, to: number, input: Mark, add: boolean): this {
    range(this.doc, from, to)
    const mark = this.before.schema.mark(input.type, input.attrs)
    const remove: Step[] = [],
      insert: Step[] = []
    this.doc.nodesBetween(from, to, (n, p, parent) => {
      if (!inline(n)) return true
      if (parent.spec.marks && !parent.spec.marks.includes(mark.type)) return false
      const a = Math.max(from, p),
        b = Math.min(to, p + n.nodeSize)
      const old = n.marks.find(m => m.type === mark.type)
      const equal = old && sameMark(old, mark)
      function push(steps: Step[], type: "addMark" | "removeMark", m: Mark) {
        const last = steps.length ? steps[steps.length - 1] : undefined
        if (
          last &&
          (last.type === "addMark" || last.type === "removeMark") &&
          last.to === a &&
          sameMark(last.mark, m)
        )
          steps[steps.length - 1] = { ...last, to: b }
        else if (a < b) steps.push({ type, from: a, to: b, mark: m })
      }
      if (old && (add ? !equal : equal)) push(remove, "removeMark", old)
      if (add && !equal) push(insert, "addMark", mark)
      return false
    })
    for (const step of [...remove, ...insert]) this.step(step)
    return this
  }
  addMark(from: number, to: number, mark: Mark) {
    return this.whole(() => this.markRange(from, to, mark, true))
  }
  removeMark(from: number, to: number, mark: Mark) {
    return this.whole(() => this.markRange(from, to, mark, false))
  }
  setSelection(selection: Selection): this {
    requireValid(!this.failed, "invalid transaction")
    this.failed = true
    const normalized = normalizeSelection(this.doc, selection)
    this.failed = false
    this.selection = Object.freeze({ ...normalized })
    this.storedMarks = null
    return this
  }
  setStoredMarks(marks: readonly Mark[] | null): this {
    requireValid(!this.failed, "invalid transaction")
    this.failed = true
    this.storedMarks = marks === null ? null : tree(this.doc).owner.marks(marks)
    this.failed = false
    return this
  }
  seal(): Change {
    if (this.sealed) return this
    this.sealed = true
    Object.freeze(this.steps)
    freeze(this.inverses)
    freeze(this.mapping.groups)
    Object.freeze(this.mapping)
    Object.freeze<object>(this)
    return this
  }
}

export class EditorState implements State {
  get commands() { return commands }
  get historySize() { return historySize(this.history) }
  readonly schema: Schema
  readonly doc: Doc
  readonly selection: Selection
  readonly storedMarks: readonly Mark[] | null
  readonly revision: number
  readonly history: History
  readonly now: () => number
  readonly undoDepth: number
  readonly redoDepth: number
  constructor(
    schema: Schema,
    doc: Doc,
    now: () => number,
    selection: Selection = near(doc, 0),
    tr?: Builder,
  ) {
    schema.check(doc)
    const normalized = normalizeSelection(doc, selection)
    this.schema = schema
    this.doc = doc
    this.selection = Object.freeze({ ...normalized })
    this.now = now
    this.storedMarks = tr?.storedMarks ?? null
    this.revision = tr ? tr.before.revision + 1 : 0
    this.history = tr
      ? updateHistory(tr.before.history, tr)
      : { selection: this.selection, marks: null, undo: [], redo: [], time: -Infinity, from: 0, to: 0 }
    this.undoDepth = this.history.undo.length
    this.redoDepth = this.history.redo.length
    Object.freeze<object>(this)
  }
  tr(meta: Meta) {
    return new Builder(this, meta)
  }
  next(tr: Builder) {
    return new EditorState(this.schema, tr.doc, this.now, tr.selection, tr)
  }
}
