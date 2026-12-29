import type { Doc, Node, NodeJSON, Position, Schema, Selection, Slice, Step } from "../api/index.ts"
import { children, common, empty, inline, range, requiredAt, requireValid, sameMark, textblock, tree } from "./model.ts"

export function bounds(doc: Doc, sel: Selection): [number, number] {
  if (sel.type === "all") return [0, doc.contentSize]
  if (sel.type === "node") {
    const node = doc.nodeAt(sel.anchor)
    requireValid(node && !node.text, "missing node")
    return [sel.anchor, sel.anchor + node.nodeSize]
  }
  return [Math.min(sel.anchor, sel.head), Math.max(sel.anchor, sel.head)]
}
export function isSurrogateSplit(parent: Node, parentOffset: number): boolean {
  if (!textblock(parent) || parentOffset <= 0 || parentOffset >= parent.contentSize) return false
  const pair = parent.textBetween(parentOffset - 1, parentOffset + 1, "\0", () => "\0")
  if (pair.length !== 2) return false
  const hi = pair.charCodeAt(0), lo = pair.charCodeAt(1)
  return hi >= 0xd800 && hi <= 0xdbff && lo >= 0xdc00 && lo <= 0xdfff
}
export function cursor(anchor: number, head = anchor): Selection {
  return { type: "text", anchor, head }
}
export function near(doc: Doc, pos: number): Selection {
  pos = Math.min(doc.contentSize, Math.max(0, pos))
  for (let delta = 0; delta <= doc.contentSize; delta++) {
    for (const p of [pos + delta, pos - delta]) {
      if (p < 0 || p > doc.contentSize) continue
      const r = doc.resolve(p)
      if (textblock(r.parent)) {
        if (isSurrogateSplit(r.parent, r.parentOffset)) continue
        return cursor(p)
      }
      const n = doc.nodeAt(p)
      if (n && !n.spec.content && !inline(n)) return { type: "node", anchor: p }
    }
  }
  return { type: "all" }
}
export function closed(content: readonly NodeJSON[]): Slice {
  return { content, openStart: 0, openEnd: 0 }
}
function jsonSize(schema: Schema, n: NodeJSON): number {
  if (n.type === "text") return n.text!.length
  return schema.spec.nodes.find(s => s.name === n.type)?.content
    ? 2 + size(schema, closed(n.content ?? []))
    : 1
}
export function size(schema: Schema, s: Slice): number {
  return s.content.reduce((sum, n) => sum + jsonSize(schema, n), 0) - s.openStart - s.openEnd
}
export function rebuild(p: Position, d: number, node: Node): Doc {
  for (let i = d - 1; i >= 0; i--) node = tree(p.node(i)).withChild(p.index(i), node)
  return node as Doc
}
function structural(doc: Doc, from: number, to: number) {
  if (from === to) return
  doc.nodesBetween(from, to, (n, p) => {
    requireValid(n.spec.content && (p < from || p + n.nodeSize > to), "structure overwrites content")
    return true
  })
}

// The two open sides of a slice are continuations of the path at each
// endpoint. Only expand those spines. Closed descendants remain intact.
function splice(doc: Doc, from: number, to: number, s: Slice): Doc {
  range(doc, from, to)
  const schema = tree(doc).owner,
    a = doc.resolve(from),
    b = doc.resolve(to)
  // Closed single-sibling replacements can reuse every unaffected chunk.
  if (s.openStart === 0 && s.openEnd === 0 && s.content.length === 1 && a.parent === b.parent &&
      a.depth === b.depth && a.start(a.depth) === b.start(b.depth)) {
    const parent = tree(a.parent), index = a.index(a.depth)
    if (index < parent.childCount && a.parentOffset === parent.offset(index) &&
        b.parentOffset === parent.offset(index + 1))
      return rebuild(a, a.depth, parent.withChild(index, schema.fromJSON(requiredAt(s.content, 0))))
  }
  const base = a.depth - s.openStart,
    d = Math.min(common(a, b), base)
  requireValid(
    Number.isInteger(d) &&
      d >= 0 &&
      base === b.depth - s.openEnd &&
      Number.isInteger(s.openEnd) &&
      s.openStart >= 0 &&
      s.openEnd >= 0,
    "open depth",
  )
  if (!s.content.length) requireValid(!s.openStart && !s.openEnd, "open empty slice")
  const shared = common(a, b)
  for (const p of [a, b])
    for (let i = shared + 1; i <= p.depth; i++)
      requireValid(!p.node(i).spec.isolating, "replacement crosses isolating boundary")
  const frames: { node: NodeJSON; list: Node[] }[] = []
  const current = (depth = 1) => requiredAt(frames, frames.length - depth)
  for (let i = d; i <= a.depth; i++) {
    const n = tree(a.node(i)),
      index = a.index(i)
    const list = children(n, 0, index)
    if (i === a.depth && a.parentOffset > n.offset(index)) {
      const c = n.child(index)
      list.push(schema.text(c.text!.slice(0, a.parentOffset - n.offset(index)), c.marks))
    }
    frames.push({ node: n.json([], null), list })
  }
  function finish(): Node {
    const frame = frames.pop()
    requireValid(frame, "unbalanced slice")
    return schema.node(frame.node.type, frame.node.attrs, frame.list, frame.node.marks)
  }
  function compatible(n: NodeJSON, depth = 1) {
    const t = current(depth).node.type
    const spec = schema.spec.nodes.find(x => x.name === n.type)
    const orig = schema.spec.nodes.find(x => x.name === t)
    requireValid(
      spec?.content &&
        (t === n.type ||
          (!orig?.isolating &&
            !spec.isolating &&
            (orig?.content === spec.content ||
              (orig?.group === "block" &&
                /^(inline|text)/.test(orig.content ?? "") &&
                /^(inline|text)/.test(spec.content))))),
      "incompatible open boundary",
    )
  }
  function emit(nodes: readonly NodeJSON[], left: number, right: number) {
    requireValid(nodes.length || (!left && !right), "short open spine")
    for (const [i, n] of nodes.entries()) {
      const l = i === 0 ? left : 0,
        r = i === nodes.length - 1 ? right : 0
      if (!l && !r) {
        current().list.push(schema.fromJSON(n))
        continue
      }
      if (l) compatible(n, l)
      else frames.push({ node: n, list: [] })
      emit(n.content ?? [], Math.max(0, l - 1), Math.max(0, r - 1))
      if (!r) {
        const child = finish()
        current().list.push(child)
      }
    }
  }
  emit(s.content, s.openStart, s.openEnd)
  requireValid(frames.length === b.depth - d + 1, "unbalanced slice")
  for (let i = b.depth; i >= d; i--) {
    const n = tree(b.node(i))
    compatible(n.json([]))
    let index = b.index(i)
    if (i < b.depth) index++
    else if (b.parentOffset > n.offset(index)) {
      const c = n.child(index)
      current().list.push(schema.text(c.text!.slice(b.parentOffset - n.offset(index)), c.marks))
      index++
    }
    current().list.push(...children(n, index))
    const child = finish()
    if (i === d) return rebuild(a, d, child)
    current().list.push(child)
  }
  throw new RangeError("empty replacement")
}
function editSlice(
  schema: Schema,
  content: readonly NodeJSON[],
  from: number,
  to: number,
  insert: readonly NodeJSON[],
): NodeJSON[] {
  const list: NodeJSON[] = []
  let p = 0,
    done = false
  for (const n of content) {
    const end = p + jsonSize(schema, n)
    if (!done && p === from) {
      list.push(...insert)
      done = true
    }
    if (end <= from || (p >= to && done)) list.push(n)
    else if (p < from || end > to) {
      if (n.text) {
        if (p < from) list.push({ ...n, text: n.text.slice(0, from - p) })
        if (!done) list.push(...insert)
        if (end > to) list.push({ ...n, text: n.text.slice(to - p) })
      } else {
        requireValid(p < from && end > to, "non-flat gap")
        const inner = editSlice(schema, n.content ?? [], from - p - 1, to - p - 1, insert)
        const { content: _, ...rest } = n
        list.push(inner.length ? { ...rest, content: inner } : rest)
      }
      done = true
    }
    p = end
  }
  if (!done && p === from) {
    list.push(...insert)
    done = true
  }
  requireValid(done && to <= p, "gap outside slice")
  return list
}

const kinds = new Set(["replace", "replaceAround", "addMark", "removeMark", "attr"])
export function apply(doc: Doc, s: Step): Doc {
  requireValid(kinds.has(s.type), "Unsupported step " + String(s.type))
  const schema = tree(doc).owner
  if (s.type === "attr") {
    const p = doc.resolve(s.pos),
      c = doc.nodeAt(s.pos)
    requireValid(c && !c.text, "attribute node")
    const updated = schema.node(c.type, { ...c.attrs, [s.name]: s.value }, children(c), c.marks)
    return rebuild(p, p.depth, tree(p.parent).withChild(p.index(p.depth), updated))
  }
  range(doc, s.from, s.to)
  if (s.type === "replace") {
    if (s.structure) structural(doc, s.from, s.to)
    return splice(doc, s.from, s.to, s.slice)
  }
  if (s.type === "replaceAround") {
    requireValid(
      s.gapFrom >= s.from && s.gapTo <= s.to && s.insert >= 0 && s.insert <= size(schema, s.slice),
      "gap",
    )
    if (s.structure) {
      structural(doc, s.from, s.gapFrom)
      structural(doc, s.gapTo, s.to)
    }
    const gap = doc.slice(s.gapFrom, s.gapTo)
    requireValid(!gap.openStart && !gap.openEnd, "open gap")
    const pos = s.insert + s.slice.openStart
    return splice(doc, s.from, s.to, {
      ...s.slice,
      content: editSlice(schema, s.slice.content, pos, pos, gap.content),
    })
  }
  const mark = schema.mark(s.mark.type, s.mark.attrs)
  const visit = (n: Node, p: number): Node => {
    if (textblock(n)) {
      if (n.spec.marks && !n.spec.marks.includes(mark.type)) return n
      const list: Node[] = []
      for (const c of children(n)) {
        const a = Math.max(0, s.from - p),
          b = Math.min(c.nodeSize, s.to - p)
        p += c.nodeSize
        if (b <= a) {
          list.push(c)
          continue
        }
        const marks = c.marks.filter(m => (s.type === "addMark" ? m.type !== mark.type : !sameMark(m, mark)))
        if (s.type === "addMark") marks.push(mark)
        if (c.text) {
          if (a) list.push(schema.text(c.text.slice(0, a), c.marks))
          list.push(schema.text(c.text.slice(a, b), marks))
          if (b < c.nodeSize) list.push(schema.text(c.text.slice(b), c.marks))
        } else list.push(schema.node(c.type, c.attrs, children(c), marks))
      }
      return tree(n).copy(list)
    }
    let result = tree(n)
    for (let i = result.locate(Math.max(0, s.from - p)); i < n.childCount; i++) {
      const start = p + result.offset(i)
      if (start >= s.to) break
      const c = n.child(i)
      if (c.spec.content) result = result.withChild(i, visit(c, start + 1))
    }
    return result
  }
  return visit(doc, 0) as Doc
}
export function invert(doc: Doc, s: Step): Step {
  const schema = tree(doc).owner
  if (s.type === "attr") {
    const node = doc.nodeAt(s.pos), held = node?.attrs[s.name]
    const value = held === undefined && node?.spec.attrs?.[s.name]?.optional ? null : held
    requireValid(value !== undefined, "missing attribute")
    return { ...s, value }
  }
  if (s.type === "replace")
    return { ...s, to: s.from + size(schema, s.slice), slice: doc.slice(s.from, s.to), structure: false }
  if (s.type === "replaceAround") {
    const before = doc.slice(s.from, s.to),
      len = s.gapTo - s.gapFrom,
      start = s.from + s.insert
    const at = s.gapFrom - s.from + before.openStart
    return {
      ...s,
      to: s.from + size(schema, s.slice) + len,
      gapFrom: start,
      gapTo: start + len,
      insert: s.gapFrom - s.from,
      slice: { ...before, content: editSlice(schema, before.content, at, at + len, []) },
    }
  }
  // Direct step replay may contain a partially redundant mark or replace a
  // mark of the same type with different attributes. Only a uniform change
  // has a single mark step as its inverse.
  let uniform = true
  doc.nodesBetween(s.from, s.to, (node, _pos, parent) => {
    if (!inline(node)) return true
    if (parent.spec.marks && !parent.spec.marks.includes(s.mark.type)) return false
    const old = node.marks.find(m => m.type === s.mark.type)
    if (s.type === "addMark" ? !!old : !old || !sameMark(old, s.mark)) uniform = false
    return false
  })
  if (!uniform)
    return { type: "replace", from: s.from, to: s.to, slice: doc.slice(s.from, s.to), structure: false }
  return { ...s, type: s.type === "addMark" ? "removeMark" : "addMark" }
}
