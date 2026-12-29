import { carried, defaultBlockType, itemAt, tableDepth } from "../api/structure.ts"
import { selected } from "../api/selected.ts"
import type {
  Attrs,
  Command,
  Commands,
  Doc,
  Node,
  NodeJSON,
  Position,
  Selection,
  Slice,
  Step,
} from "../api/index.ts"
import { children, common, empty, inline, requiredAt, sameMark, textblock, tree } from "./model.ts"
import { bounds, closed, cursor, near } from "./transform.ts"
import { Builder, EditorState } from "./state.ts"

function command(
  build: (tr: Builder) => boolean,
  origin: "command" | "typing" | "undo" | "redo" = "command",
): Command {
  return (state, dispatch) => {
    const s = state as EditorState,
      tr = s.tr({ origin, time: s.now() })
    try {
      if (!build(tr)) return false
    } catch (e) {
      if (e instanceof RangeError) return false
      throw e
    }
    return dispatch ? dispatch(tr) : true
  }
}
function history(origin: "undo" | "redo") {
  return command(tr => {
    const stack = tr.before.history[origin]
    const e = stack.length ? stack[stack.length - 1] : undefined
    if (!e) return false
    for (const step of e.steps) tr.step(step)
    tr.setSelection(e.selection).setStoredMarks(e.marks)
    return true
  }, origin)
}
function container(type: string, attrs?: Attrs, content: NodeJSON[] = []): NodeJSON {
  return { type, ...(attrs ? { attrs } : {}), ...(content.length ? { content } : {}) }
}
function around(
  tr: Builder,
  from: number,
  to: number,
  gapFrom: number,
  gapTo: number,
  insert: number,
  slice: Slice,
) {
  tr.step({ type: "replaceAround", from, to, gapFrom, gapTo, insert, slice, structure: true })
  return true
}
function point(tr: Builder) {
  const [a, b] = bounds(tr.doc, tr.selection)
  return { a, b, p: tr.doc.resolve(a), q: tr.doc.resolve(b) }
}
function blockRange(tr: Builder) {
  const { p, q } = point(tr)
  let d = common(p, q)
  if (textblock(p.node(d))) d--
  const n = tree(p.node(d)),
    i = p.index(d),
    j = q.index(d) + (q.depth > d ? 1 : 0)
  if (n.spec.isolating || j <= i) throw new RangeError("invalid block range")
  const from = p.start(d) + n.offset(i),
    to = p.start(d) + n.offset(j)
  return { d, n, i, j, from, to, p, q }
}
function wrap(type: string, attrs?: Attrs, list = false) {
  return command(tr => {
    const { from, to, i, j, n } = blockRange(tr)
    const item = tr.before.schema.spec.nodes.find(n => n.name === type)?.content?.replace(/[+*]$/, "") ?? ""
    const inner = list ? [container(item)] : []
    around(tr, from, to, from, to, list ? 2 : 1, closed([container(type, attrs, inner)]))
    if (list) {
      for (let k = j - 1; k > i; k--) {
        const pos = from + 2 + n.offset(k) - n.offset(i)
        tr.step({
          type: "replace",
          from: pos,
          to: pos,
          structure: true,
          slice: { content: [container(item), container(item)], openStart: 1, openEnd: 1 },
        })
      }
    }
    return true
  })
}
function ancestor(p: Position, type: string) {
  for (let i = p.depth; i > 0; i--) if (p.node(i).type === type) return i
  return 0
}
function liftItem(tr: Builder, type: string) {
  const { p, q } = point(tr),
    d = ancestor(p, type)
  if (d < 2 || d > q.depth || p.start(d - 1) !== q.start(d - 1)) return false
  const list = tree(p.node(d - 1)),
    i = p.index(d - 1),
    j = q.index(d - 1) + 1
  const first = p.before(d),
    last = q.after(d)
  const nested = d > 2 && p.node(d - 2).type === type
  const left = children(list, 0, i),
    right = children(list, j)
  const selected = children(list, i, j)
  // The line of an item that leaves its list takes on what was of the item.
  const line = (item: Node): Node => {
    const own = item.child(0), more = carried(tr.before.schema, item, own.type)
    return more ? tr.before.schema.fromJSON({ ...own.toJSON(), attrs: { ...own.attrs, ...more } }) : own
  }
  if (!nested && i === 0 && j === 1 && !right.length && line(selected[0]!) === selected[0]!.child(0))
    return around(tr, p.before(d - 1), p.after(d - 1), first + 1, last - 1, 0, empty)
  const output: Node[] = []
  if (left.length) output.push(list.copy(left))
  if (nested) {
    const parent = tree(p.node(d - 2)),
      index = p.index(d - 2)
    const before = children(parent, 0, index)
    const after = children(parent, index + 1)
    const end = tree(requiredAt(selected, selected.length - 1))
    selected[selected.length - 1] = end.copy([
      ...children(end),
      ...(right.length ? [list.copy(right)] : []),
      ...after,
    ])
    output.splice(0, output.length, parent.copy([...before, ...output]), ...selected)
  } else {
    for (const n of selected) output.push(line(n), ...children(n, 1))
    if (right.length) output.push(list.copy(right))
  }
  const start = p.before(nested ? d - 2 : d - 1)
  const shift =
    start +
    (nested || left.length ? requiredAt(output, 0).nodeSize : 0) +
    (nested ? 1 : 0) -
    first -
    1
  const sel = tr.selection
  tr.replace(start, p.after(nested ? d - 2 : d - 1), closed(output.map(n => n.toJSON())))
  if (sel.type === "text") {
    const map = (pos: number) =>
      pos + shift - (nested ? 0 : 2 * (tr.before.doc.resolve(pos).index(d - 1) - i))
    tr.setSelection(cursor(map(sel.anchor), map(sel.head)))
  }
  return true
}
function sink(type: string) {
  return command(tr => {
    const { p, q } = point(tr),
      d = ancestor(p, type)
    if (d < 2 || q.depth < d || p.start(d - 1) !== q.start(d - 1) || !p.index(d - 1)) return false
    const list = p.node(d - 1),
      prev = list.child(p.index(d - 1) - 1)
    const nested = prev.child(prev.childCount - 1).type === list.type
    const depth = nested ? 3 : 1,
      start = p.before(d),
      end = q.after(d)
    const shell = container(type, prev.attrs, [
      container(list.type, list.attrs, nested ? [container(type)] : []),
    ])
    return around(tr, start - depth, end, start, end, 1, { content: [shell], openStart: depth, openEnd: 0 })
  })
}
function lift(tr: Builder) {
  const { p, d, n, i, j, from, to } = blockRange(tr)
  if (!d || n.spec.isolating) return false
  if (itemAt(p)) return liftItem(tr, p.node(itemAt(p)).type)
  const left = i > 0,
    right = j < n.childCount
  const edges: NodeJSON[] = []
  if (left) edges.push(n.json([]))
  if (right) edges.push(n.json([]))
  return around(tr, left ? from : from - 1, right ? to : to + 1, from, to, left ? 1 : 0, {
    content: edges,
    openStart: left ? 1 : 0,
    openEnd: right ? 1 : 0,
  })
}
/** The selected blocks go under the block before them: into the last item of a list, or into a quote. */
export const indent = command(tr => {
  const { n, i, from, to } = blockRange(tr)
  if (!i) return false
  const prev = n.child(i - 1), last = prev.childCount ? prev.child(prev.childCount - 1) : null
  const list = last !== null && prev.spec.content === last.type + "+" && last.spec.content?.endsWith("block*") === true
  if (list ? last.attrs.open === false : prev.spec.content !== "block+") return false
  const shell = container(prev.type, prev.attrs, list ? [container(last.type, last.attrs)] : [])
  const depth = list ? 2 : 1
  return around(tr, from - depth, to, from, to, 0, { content: [shell], openStart: depth, openEnd: 0 })
})
/** Blocks under the first one of an item or a quote come after it. Those of an item take what follows them along. */
export const outdent = command(tr => {
  const { p, d, n, i, from, to } = blockRange(tr)
  if (!d || !i) return false
  if (n.spec.content === "block+") return lift(tr)
  const list = p.node(d - 1)
  if (list.spec.content !== n.type + "+") return false
  const end = p.start(d) + n.contentSize, next = p.index(d - 1) + 1 < list.childCount
  const content = [container(list.type, list.attrs, [container(n.type, n.attrs)])]
  if (next) content.push(container(list.type, list.attrs))
  return to <= end && around(tr, from, next ? end + 1 : end + 2, from, end, 2, { content, openStart: 2, openEnd: next ? 1 : 0 })
})
function split(tr: Builder, item?: string) {
  let { a, b, p } = point(tr)
  if (!textblock(p.parent)) return false
  if (a !== b) {
    tr.delete(a, b)
    p = tr.doc.resolve(a)
  }
  if (p.parent.spec.code) {
    tr.insertText("\n", a, a)
    return true
  }
  if (p.parent.spec.isolating) return false
  const d = p.depth
  const inItem = d > 1 && itemAt(p) === d - 1
  if (item && (!inItem || p.node(d - 1).type !== item)) return false
  if (inItem && !p.parent.contentSize && p.node(d - 1).childCount === 1)
    return liftItem(tr, p.node(d - 1).type)
  if (
    !item &&
    d > 1 &&
    p.node(d - 1).spec.content === "block+" &&
    !p.parent.contentSize &&
    p.index(d - 1) === p.node(d - 1).childCount - 1
  )
    return lift(tr)
  const depth = inItem ? 2 : 1
  let left = tree(p.parent).json([]),
    right = left
  if (p.parentOffset === p.parent.contentSize) {
    const type = defaultBlockType(tr.before.schema)
    if (p.parent.type !== type) right = { type }
  }
  if (inItem) {
    const own = p.node(d - 1)
    left = tree(own).json([left])
    right = container(own.type, carried(tr.before.schema, own, own.type), [right])
  }
  tr.step({
    type: "replace",
    from: a,
    to: a,
    structure: true,
    slice: { content: [left, right], openStart: depth, openEnd: depth },
  })
  tr.setSelection(cursor(a + depth * 2))
  return true
}
export function erase(tr: Builder, back: boolean, unit: "grapheme" | "word" = "grapheme") {
  const { p, q, a, b } = point(tr)
  if (a !== b) {
    const shared = common(p, q)
    for (const pos of [p, q])
      for (let i = shared + 1; i <= pos.depth; i++)
        if (pos.node(i).spec.isolating) return false
    tr.replaceSelection(empty)
    return true
  }
  if (!textblock(p.parent)) return false
  const n = p.parent,
    off = p.parentOffset
  if (back ? off > 0 : off < n.contentSize) {
    const text = n.textBetween(0, n.contentSize, "", x => (x.type === "hard_break" ? "\n" : "\ufffc"))
    const segments = new Intl.Segmenter(undefined, { granularity: unit }).segment(text)
    let part = segments.containing(back ? off - 1 : off)
    if (!part) return false
    const initialStart = part.index,
      initialEnd = part.index + part.segment.length
    while (unit === "word" && !part.isWordLike) {
      const next = segments.containing(back ? part.index - 1 : part.index + part.segment.length)
      if (!next) break
      part = next
    }
    const from = unit === "grapheme" ? Math.min(off, initialStart, part.index) : (back ? Math.min(off, part.index) : off),
      to = unit === "grapheme" ? Math.max(off, back ? initialEnd : part.index + part.segment.length) : (back ? off : Math.max(off, part.index + part.segment.length))
    tr.delete(p.start(p.depth) + from, p.start(p.depth) + to)
    return true
  }
  const plain = defaultBlockType(tr.before.schema)
  if (back && !off && n.type !== plain && !n.spec.code && !n.spec.isolating) {
    const pos = p.before(p.depth)
    return around(tr, pos, pos + n.nodeSize, pos + 1, pos + n.nodeSize - 1, 1, closed([container(plain, carried(tr.before.schema, n, plain))]))
  }
  if (back && !off && !n.contentSize && n.spec.code) {
    const pos = p.before(p.depth)
    return around(tr, pos, pos + n.nodeSize, pos + 1, pos + n.nodeSize - 1, 1, closed([{ type: defaultBlockType(tr.before.schema) }]))
  }
  if (n.spec.isolating) {
    // Allow Backspace at start of an empty table to remove the table instead of trapping the user.
    const td = tableDepth(p)
    if (back && !off && td > 0 && !p.index(td) && !p.index(td + 1)) {
      const table = p.node(td)
      if (!table.textBetween(0, table.contentSize, "", () => "\ufffc")) {
        const start = p.before(td)
        tr.replace(start, p.after(td), closed([{ type: defaultBlockType(tr.before.schema) }]))
        tr.setSelection(cursor(start + 1))
        return true
      }
    }
    return false
  }
  for (let d = p.depth - 1; d >= 0; d--) {
    const parent = p.node(d),
      i = p.index(d) + (back ? -1 : 1)
    if (parent.spec.isolating) return false
    if (i < 0 || i >= parent.childCount) {
      if (back && itemAt(p) === d + 1) return liftItem(tr, p.node(d + 1).type)
      continue
    }
    const other = parent.child(i)
    if (!other.spec.content) {
      tr.setSelection({ type: "node", anchor: back ? p.before(d + 1) - other.nodeSize : p.after(d + 1) })
      return true
    }
    if (other.spec.isolating) return false
    const width = 2 * (p.depth - d)
    const from = back ? a - width : a
    tr.step({ type: "replace", from, to: from + width, slice: empty, structure: true })
    return true
  }
  return back && p.depth > 1 && lift(tr)
}
export const commands: Commands = {
  undo: history("undo"),
  redo: history("redo"),
  selectAll: command(tr => {
    tr.setSelection({ type: "all" })
    return true
  }),
  enter: command(tr => split(tr)),
  backspace: command(tr => erase(tr, true), "typing"),
  deleteForward: command(tr => erase(tr, false), "typing"),
  lift: command(lift),
  wrapIn: wrap,
  wrapInList: (type, attrs) => wrap(type, attrs, true),
  splitListItem: type => command(tr => split(tr, type)),
  liftListItem: type => command(tr => liftItem(tr, type)),
  sinkListItem: sink,
  toggleMark: mark =>
    command(tr => {
      const { p } = point(tr), { spans } = selected(tr)
      if (!spans.length) {
        if (!textblock(p.parent) || (p.parent.spec.marks && !p.parent.spec.marks.includes(mark.type)))
          return false
        const base = tr.storedMarks ?? p.marks(),
          next = base.filter(m => m.type !== mark.type)
        if (!base.some(m => sameMark(m, mark))) next.push(mark)
        tr.setStoredMarks(next)
        return true
      }
      let active = false
      for (const { from, to } of spans)
        tr.doc.nodesBetween(from, to, n => {
          if (n.marks.some(m => sameMark(m, mark))) active = true
          return true
        })
      for (const { from, to } of spans)
        if (active) tr.removeMark(from, to, mark)
        else tr.addMark(from, to, mark)
      return tr.steps.length > 0
    }),
  setBlockType: (type, attrs) =>
    command(tr => {
      const { a, b, p } = point(tr),
        targets: number[] = []
      if (a === b && textblock(p.parent)) targets.push(p.before(p.depth))
      else
        tr.doc.nodesBetween(a, b, (n, pos) => {
          if (textblock(n)) targets.push(pos)
          return !textblock(n)
        })
      for (const pos of targets.reverse()) {
        const node = tr.doc.nodeAt(pos)!,
          newNode = tr.before.schema.node(type, { ...carried(tr.before.schema, node, type), ...attrs })
        if (
          !textblock(newNode) ||
          node.spec.isolating ||
          (node.type === type && Object.keys(newNode.attrs).every(name => node.attrs[name] === newNode.attrs[name]))
        )
          continue
        if (newNode.spec.code) {
          const marks: Step[] = []
          tr.doc.nodesBetween(pos + 1, pos + node.nodeSize - 1, (n, start) => {
            if (inline(n))
              for (const mark of n.marks)
                marks.push({ type: "removeMark", mark, from: start, to: start + n.nodeSize })
            return true
          })
          for (const s of marks) tr.step(s)
        }
        around(tr, pos, pos + node.nodeSize, pos + 1, pos + node.nodeSize - 1, 1, closed([newNode.toJSON()]))
      }
      return tr.steps.length > 0
    }),
  insertNode: n =>
    command(tr => {
      tr.replaceSelection(closed([n.toJSON()]))
      return true
    }),
  setNodeAttr: (pos, name, value) =>
    command(tr => {
      tr.step({ type: "attr", pos, name, value })
      return true
    }),
}
