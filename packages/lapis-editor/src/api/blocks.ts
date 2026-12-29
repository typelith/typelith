import { sameType, type Doc, type Node, type NodeJSON } from "./model.ts"
import type { Command, Selection, State, Transaction } from "./state.ts"
import { carried, defaultBlockType, tryDispatch } from "./structure.ts"

// Blocks as a reader sees them: a paragraph, a list item, a quote, a table.
// Lists have no block of their own, and the first line of an item or a quote
// belongs to that item or quote.
export interface Block {
  readonly pos: number
  readonly node: Node
  /** Nesting below the document, counting only blocks. */
  readonly level: number
  /** Index of the enclosing block in the list, or -1. */
  readonly parent: number
}
export type Side = "before" | "after" | "child"

const itemLike = (n: Node) => !n.spec.group && !n.spec.isolating && !!n.spec.content?.includes("block")
export const isList = (n: Node) =>
  n.spec.group === "block" && !n.spec.isolating && n.childCount > 0 && itemLike(n.child(0))
/** Items, quotes and callouts share their first child only if it is a line. */
export const isNest = (n: Node) => n.type !== "doc" && (itemLike(n) || (n.spec.group === "block" && n.spec.content === "block+"))
const inlineOnly = (n: Node) => !!n.spec.content && !n.spec.isolating && /^(inline|text)\*$/.test(n.spec.content)

const cache = new WeakMap<Node, readonly Block[]>()
/** Every block in document order. Cached per document. */
export function blocksOf(doc: Doc): readonly Block[] {
  const old = cache.get(doc)
  if (old) return old
  const out: Block[] = []
  function walk(parent: Node, start: number, from: number, level: number, owner: number) {
    let pos = start
    for (let i = 0; i < parent.childCount; i++) {
      const n = parent.child(i)
      if (i >= from) {
        if (isList(n)) walk(n, pos + 1, 0, level, owner)
        else {
          const at = out.length
          out.push({ pos, node: n, level, parent: owner })
          if (isNest(n)) walk(n, pos + 1, inlineOnly(n.child(0)) ? 1 : 0, level + 1, at)
        }
      }
      pos += n.nodeSize
    }
  }
  walk(doc, 0, 0, 0, -1)
  cache.set(doc, out)
  return out
}
/** Index in blocksOf of the innermost block at a position. */
export function blockIndex(doc: Doc, pos: number): number {
  const list = blocksOf(doc)
  let lo = 0, hi = list.length - 1
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (list[mid]!.pos <= pos) lo = mid
    else hi = mid - 1
  }
  while (lo >= 0 && list[lo]!.pos + list[lo]!.node.nodeSize <= pos && list[lo]!.parent >= 0) lo = list[lo]!.parent
  return Math.max(0, lo)
}
export function blockAt(doc: Doc, pos: number): Block {
  return blocksOf(doc)[blockIndex(doc, pos)]!
}
/** Start of the block's own line of text, or null when a child owns it. */
export function firstText(block: Block): number | null {
  const { node, pos } = block
  if (inlineOnly(node)) return pos + 1
  return isNest(node) && inlineOnly(node.child(0)) ? pos + 2 : null
}
/** Drop blocks that lie inside another one of the list, and sort. */
export function outermost(doc: Doc, positions: readonly number[]): number[] {
  const out: number[] = []
  let end = -1
  for (const pos of [...positions].sort((a, b) => a - b)) {
    if (pos < end) continue
    const n = doc.nodeAt(pos)
    if (!n) continue
    out.push(pos)
    end = pos + n.nodeSize
  }
  return out
}

// One block taken out of the document, with the list it came from.
type Loose = { node: NodeJSON; list: NodeJSON | null }
function loose(doc: Doc, pos: number): Loose {
  const p = doc.resolve(pos), node = doc.nodeAt(pos)
  if (!node) throw new RangeError("missing block")
  const { type, attrs, marks } = p.parent
  // The list alone: with its items, or for a block with the whole document, many blocks would take a time that grows as their square.
  const list = isList(p.parent) ? { type, ...(Object.keys(attrs).length ? { attrs } : {}), ...(marks.length ? { marks } : {}) } : null
  return { node: node.toJSON(), list }
}
type Open = { list: NodeJSON; content: NodeJSON[] }
function grouped(items: readonly Loose[]): NodeJSON[] {
  const out: NodeJSON[] = []
  let open: Open | null = null
  for (const { node, list } of items) {
    if (!list) {
      out.push(node)
      open = null
    } else if (open && sameType(open.list, list)) open.content.push(node)
    else {
      const content = [node]
      open = { list, content }
      out.push({ ...list, content })
    }
  }
  return out
}
const step = (tr: Transaction, from: number, to: number, content: readonly NodeJSON[] = [], open = 0) =>
  tr.replace(from, to, { content, openStart: open, openEnd: open })

/** Join two lists of one kind that meet at a position. */
function join(tr: Transaction, pos: number): boolean {
  if (pos <= 0 || pos >= tr.doc.contentSize) return false
  const p = tr.doc.resolve(pos), i = p.index(p.depth)
  if (inlineOnly(p.parent) || !i || i >= p.parent.childCount) return false
  const a = p.parent.child(i - 1), b = p.parent.child(i)
  if (!isList(a) || !sameType(a, b)) return false
  tr.step({ type: "replace", from: pos - 1, to: pos + 1, slice: { content: [], openStart: 0, openEnd: 0 }, structure: true })
  return true
}
function remove(tr: Transaction, pos: number) {
  const p = tr.doc.resolve(pos)
  let d = p.depth, from = pos, to = pos + tr.doc.nodeAt(pos)!.nodeSize
  while (d > 0 && p.node(d).childCount === 1) {
    from = p.before(d)
    to = p.after(d)
    d--
  }
  if (!d && p.node(0).childCount === 1) {
    step(tr, from, to, [{ type: defaultBlockType(tr.before.schema) }])
    return
  }
  step(tr, from, to)
  join(tr, from)
}
/** Insert next to, or nested in, the block at `pos`; returns the new positions. */
function insert(tr: Transaction, pos: number, side: Side, items: readonly Loose[]): number[] {
  const node = tr.doc.nodeAt(pos)
  if (!node || !items.length) throw new RangeError("missing target")
  const p = tr.doc.resolve(pos)
  const blocks = grouped(items)
  let at = side === "before" ? pos : side === "after" ? pos + node.nodeSize : pos + node.nodeSize - 1
  if (side === "child" && !isNest(node)) throw new RangeError("not a nesting block")
  const nodes = blocks.map(b => tr.before.schema.fromJSON(b))
  const count = nodes.reduce((sum, n) => sum + n.nodeSize, 0)
  if (side !== "child" && isList(p.parent)) {
    const list = p.parent, i = p.index(p.depth) + (side === "after" ? 1 : 0)
    if (nodes.length === 1 && sameType(nodes[0]!, list)) {
      step(tr, at, at, blocks[0]!.content!)
      return placed(tr, at, at + count - 2)
    }
    if (!i) at = p.before(p.depth)
    else if (i === list.childCount) at = p.after(p.depth)
    else {
      const { content: _, ...shell } = list.toJSON()
      step(tr, at, at, [shell, ...blocks, shell], 1)
      at++
      return joined(tr, at, count)
    }
  }
  step(tr, at, at, blocks)
  return joined(tr, at, count)
}
function joined(tr: Transaction, from: number, size: number) {
  let to = from + size
  if (join(tr, to)) to--
  if (join(tr, from)) {
    from--
    to -= 2
  }
  return placed(tr, from, to)
}
function placed(tr: Transaction, from: number, to: number) {
  // A paragraph inserted first in a frame becomes the frame's own line.
  const node = tr.doc.nodeAt(from)
  if (node && inlineOnly(node)) {
    const owner = blockAt(tr.doc, from)
    if (owner.pos < from) return [owner.pos]
  }
  return outermost(tr.doc, blocksOf(tr.doc).filter(b => b.pos >= from && b.pos < to).map(b => b.pos))
}
const begin = (s: State) => s.tr({ origin: "command", time: s.now(), closeHistory: true })
/** Put the caret at the end of a block's own line. */
export function caretIn(doc: Doc, pos: number, end = true) {
  const block = blockAt(doc, pos)
  const start = firstText(block)
  if (start === null) return { type: "node" as const, anchor: block.pos }
  const at = end ? start + doc.resolve(start).parent.contentSize : start
  return { type: "text" as const, anchor: at, head: at }
}
/** A caret somewhere valid near a block: tables take their first cell. */
export function enter(doc: Doc, pos: number, end = true) {
  let node = doc.nodeAt(pos)
  while (node && (isList(node) || (isNest(node) && !inlineOnly(node.child(0))))) {
    node = node.child(0)
    pos++
  }
  if (node?.spec.isolating) return { type: "text" as const, anchor: pos + 3, head: pos + 3 }
  return caretIn(doc, pos, end)
}
export type BlockResult = { tr: Transaction; positions: number[] }
function build(s: State, run: (tr: Transaction) => number[]): BlockResult | null {
  const tr = begin(s)
  try {
    const positions = run(tr)
    if (!tr.steps.length || tr.doc.eq(s.doc)) return null
    if (positions.length) tr.setSelection(enter(tr.doc, positions[positions.length - 1]!))
    return { tr, positions }
  } catch (e) {
    if (e instanceof RangeError) return null
    throw e
  }
}
export function moveBlocks(s: State, from: readonly number[], to: number, side: Side): BlockResult | null {
  const positions = outermost(s.doc, from)
  if (positions.some(pos => to >= pos && to < pos + s.doc.nodeAt(pos)!.nodeSize)) return null
  return build(s, tr => {
    const items = positions.map(pos => loose(s.doc, pos))
    for (const pos of [...positions].reverse()) remove(tr, pos)
    return insert(tr, tr.mapping.map(to, 1), side, items)
  })
}
/** The blocks as a selection. The caret waits in `at`, for a preedit, a copy or an undo. */
export function blockSelection(doc: Doc, from: readonly number[], at?: number): Selection {
  const blocks = outermost(doc, from)
  const caret = enter(doc, at !== undefined && blocks.includes(at) ? at : (blocks[blocks.length - 1] ?? 0))
  return blocks.length ? { ...caret, blocks } : caret
}
/** Whether no other block lies between these. */
export function adjoining(doc: Doc, from: readonly number[]): boolean {
  const all = blocksOf(doc), positions = outermost(doc, from)
  return positions.every((pos, i) => {
    if (!i) return true
    const last = positions[i - 1]!, end = last + doc.nodeAt(last)!.nodeSize
    return !all.slice(blockIndex(doc, last) + 1, blockIndex(doc, pos)).some(b => b.pos >= end)
  })
}
/** Take blocks out, and put the caret in the one before them. */
export function dropBlocks(tr: Transaction, from: readonly number[]): void {
  const { doc } = tr, positions = outermost(doc, from)
  const before = blocksOf(doc)[blockIndex(doc, positions[0]!) - 1]
  for (const pos of [...positions].reverse()) remove(tr, pos)
  const at = before ? tr.mapping.map(before.pos, 1) : 0
  tr.setSelection(enter(tr.doc, blockAt(tr.doc, Math.min(at, tr.doc.contentSize - 1)).pos))
}
export function deleteBlocks(s: State, from: readonly number[]): BlockResult | null {
  if (!outermost(s.doc, from).length) return null
  return build(s, tr => {
    dropBlocks(tr, from)
    return []
  })
}
/** One paragraph with `text` in the place of blocks that adjoin, and the caret after the text. */
export function fillBlocks(tr: Transaction, from: readonly number[], text = ""): void {
  const { doc } = tr, positions = outermost(doc, from), first = positions[0]!, last = positions[positions.length - 1]!
  const node: NodeJSON = { type: defaultBlockType(tr.before.schema), ...(text ? { content: [{ type: "text", text }] } : {}) }
  const a = doc.resolve(first), b = doc.resolve(last)
  let at = first, end = last + doc.nodeAt(last)!.nodeSize
  // A list all of whose items are selected goes with them.
  if (isList(a.parent) && !a.index(a.depth) && a.after(a.depth) <= end) at = a.before(a.depth)
  if (isList(b.parent) && b.index(b.depth) === b.parent.childCount - 1 && b.before(b.depth) >= at) end = b.after(b.depth)
  const p = doc.resolve(at), q = doc.resolve(end)
  // One step where that is one run of siblings: what is typed after it joins it in the history.
  if (p.depth === q.depth && p.start(p.depth) === q.start(q.depth) && !isList(p.parent)) step(tr, at, end, [node])
  else {
    at = insert(tr, last, "after", [{ node, list: null }])[0]!
    for (const pos of [...positions].reverse()) {
      const size = tr.doc.contentSize
      remove(tr, pos)
      at += tr.doc.contentSize - size
    }
  }
  const caret = at + 1 + text.length
  tr.setSelection({ type: "text", anchor: caret, head: caret })
}
export function duplicateBlocks(s: State, from: readonly number[]): BlockResult | null {
  const positions = outermost(s.doc, from)
  if (!positions.length) return null
  return build(s, tr => insert(tr, positions[positions.length - 1]!, "after", positions.map(pos => loose(s.doc, pos))))
}
/** An empty paragraph next to a block. */
export function insertBlock(s: State, pos: number, side: "before" | "after"): BlockResult | null {
  return build(s, tr => insert(tr, pos, side, [{ node: { type: defaultBlockType(s.schema) }, list: null }]))
}
/** Move blocks one place among their siblings; at an edge they leave the parent block. */
export function shiftBlocks(s: State, from: readonly number[], dir: -1 | 1): BlockResult | null {
  const positions = outermost(s.doc, from), all = blocksOf(s.doc)
  if (!positions.length) return null
  const edge = blockIndex(s.doc, positions[dir < 0 ? 0 : positions.length - 1]!)
  const self = all[edge]!
  let i = edge + dir
  if (dir > 0) while (i < all.length && all[i]!.level > self.level) i++
  else while (i >= 0 && all[i]!.level > self.level) i--
  const target = all[i]
  if (!target) return null
  if (target.level < self.level) return dir < 0 || self.parent < 0
    ? moveBlocks(s, positions, target.pos, "before")
    : moveBlocks(s, positions, all[self.parent]!.pos, "after")
  return moveBlocks(s, positions, target.pos, dir < 0 ? "before" : "after")
}
export function nestBlocks(s: State, from: readonly number[], dir: -1 | 1): BlockResult | null {
  const positions = outermost(s.doc, from), all = blocksOf(s.doc)
  if (!positions.length) return null
  const index = blockIndex(s.doc, positions[0]!), self = all[index]!
  if (dir < 0) return self.parent < 0 ? null : moveBlocks(s, positions, all[self.parent]!.pos, "after")
  let i = index - 1
  while (i >= 0 && all[i]!.level > self.level) i--
  const prev = all[i]
  return prev && prev.level === self.level && isNest(prev.node) ? moveBlocks(s, positions, prev.pos, "child") : null
}

/** Whether the block is of that kind already: an item by the list it is in, and only the given attributes count. */
export function isKind(doc: Doc, pos: number, type: string, attrs?: NodeJSON["attrs"]): boolean {
  const n = doc.nodeAt(pos)!, own = itemLike(n) ? doc.resolve(pos).parent : n
  return own.type === type && Object.entries(attrs ?? {}).every(([name, value]) => own.attrs[name] === value)
}
/** Whether the block has a line of text that can be of another kind. */
export function canConvert(n: Node, code: boolean): boolean {
  const line = isNest(n) ? n.child(0) : n
  if (!inlineOnly(line)) return false
  if (!code || !line.childCount) return true
  let text = false, others = false
  for (let i = 0; i < line.childCount; i++) {
    const c = line.child(i)
    if (c.text !== null || c.type === "hard_break") text = true
    else others = true
  }
  return text || !others
}
function convert(schema: State["schema"], doc: Doc, pos: number, type: string, attrs: NodeJSON["attrs"]): Loose[] | null {
  const { node, list } = loose(doc, pos), n = doc.nodeAt(pos)!
  const nest = isNest(n)
  if (!canConvert(n, false)) return null
  const head = nest ? node.content![0]! : node
  const rest = nest ? node.content!.slice(1) : []
  const inline = head.content ?? []
  const spec = schema.spec.nodes.find(x => x.name === type)
  if (!spec) return null
  const own = (type: string, more?: NodeJSON["attrs"]) => {
    const all = { ...(nest ? carried(schema, n.child(0), type) : {}), ...carried(schema, n, type), ...more }
    return Object.keys(all).length ? { type, attrs: all } : { type }
  }
  const shell = own(type, attrs)
  const fill = (content: readonly NodeJSON[]) => (content.length ? { content } : {})
  if (spec.code) {
    // Code holds text. What else is on the line follows in a paragraph, and the nested blocks after that.
    const text = inline.map(x => (x.type === "hard_break" ? "\n" : (x.text ?? ""))).join("")
    const others = inline.filter(x => x.type !== "hard_break" && x.text === undefined)
    if (!text && others.length) return null
    return [{ ...shell, ...fill(text ? [{ type: "text", text }] : []) },
      ...(others.length ? [{ type: defaultBlockType(schema), content: others }] : []), ...rest].map(node => ({ node, list: null }))
  }
  if (/^(inline|text)\*$/.test(spec.content ?? ""))
    return [{ node: { ...shell, ...fill(inline) }, list: null }, ...rest.map(node => ({ node, list: null }))]
  const body = [{ type: defaultBlockType(schema), ...fill(inline) }, ...rest]
  if (spec.content === "block+") return [{ node: { ...shell, content: body }, list: null }]
  const item = spec.content?.replace(/\+$/, "")
  if (!item || !schema.spec.nodes.some(x => x.name === item && x.content?.includes("block"))) return null
  return [{ node: { ...own(item), content: body }, list: list?.type === type && !attrs ? list : attrs ? { type, attrs } : { type } }]
}
/** Turn blocks into another kind, keeping their text, marks and nested blocks. Those of that kind already stay as they are. */
export function convertBlocks(s: State, from: readonly number[], type: string, attrs?: NodeJSON["attrs"]): BlockResult | null {
  const positions = outermost(s.doc, from), sel = s.selection
  const only = positions.length === 1 && sel.type === "text" ? positions[0]! : -1
  const start = only < 0 ? null : firstText({ pos: only, node: s.doc.nodeAt(only)!, level: 0, parent: -1 })
  const result = build(s, tr => {
    const out: number[] = []
    let done = 0
    for (const pos of [...positions].reverse()) {
      if (isKind(s.doc, pos, type, attrs)) continue
      const next = convert(s.schema, s.doc, pos, type, attrs)
      if (!next) continue
      done++
      insert(tr, pos, "after", next)
      remove(tr, pos)
    }
    if (!done) throw new RangeError("nothing to convert")
    for (const pos of positions) {
      const at = tr.mapping.map(pos, -1)
      const node = tr.doc.nodeAt(at)
      const next = node && inlineOnly(node) ? blockAt(tr.doc, at) : blocksOf(tr.doc).find(b => b.pos >= at)
      if (next) out.push(next.pos)
    }
    return out.sort((a, b) => a - b)
  })
  if (result && start !== null && sel.type === "text") {
    const at = firstText(blockAt(result.tr.doc, result.positions[0]!))
    if (at !== null) {
      const max = at + result.tr.doc.resolve(at).parent.contentSize
      const map = (pos: number) => Math.max(at, Math.min(max, at + pos - start))
      result.tr.setSelection({ type: "text", anchor: map(sel.anchor), head: map(sel.head) })
    }
  }
  return result
}
/** Blocks as a clipboard slice, with the lists that hold them. */
export function sliceBlocks(doc: Doc, from: readonly number[]): NodeJSON[] {
  return grouped(outermost(doc, from).map(pos => loose(doc, pos)))
}
/** The same change as one step when it only replaced the top-level block at `index`: peers and history see one replacement. */
function compact(s: State, result: BlockResult, index: number): BlockResult {
  const old = s.doc, now = result.tr.doc, added = now.childCount - old.childCount + 1
  const content: NodeJSON[] = []
  let from = 0
  for (let i = 0; i < index; i++) from += old.child(i).nodeSize
  for (let i = index; i < index + added; i++) content.push(now.child(i).toJSON())
  const tr = begin(s).replace(from, from + old.child(index).nodeSize, { content, openStart: 0, openEnd: 0 })
  // A list may have joined its neighbour; then the steps stay.
  return tr.doc.eq(now) ? { tr: tr.setSelection(result.tr.selection), positions: result.positions } : result
}
/**
 * Drop the text between two positions of one line, then turn that block into another kind if nothing
 * is left of its line, or else put a new block after it. `nodes` replaces the kinds that hold no text.
 * With `side`, `from` is a block and the new one goes on that side of it, whatever is in it.
 */
export function placeBlock(s: State, from: number, to: number, type: string, attrs?: NodeJSON["attrs"], nodes?: readonly NodeJSON[], side?: "before" | "after"): BlockResult | null {
  const result = build(s, tr => {
    if (!side && to > from) step(tr, from, to)
    let pos = side ? from : blockAt(tr.doc, from).pos
    if (side || tr.doc.resolve(from).parent.contentSize) {
      // Before a frame's first block the temporary paragraph shares the frame's line.
      const at = insert(tr, pos, side ?? "after", [{ node: { type: defaultBlockType(s.schema) }, list: null }])[0]!
      pos = firstText(blockAt(tr.doc, at))! - 1
    }
    const old = tr.doc.nodeAt(pos)!
    if (nodes && !canConvert(old, false)) throw new RangeError("no line to replace")
    const items = nodes
      ? [...nodes, ...(isNest(old) ? old.toJSON().content!.slice(1) : [])].map(node => ({ node, list: null }))
      : convert(s.schema, tr.doc, pos, type, attrs)
    if (!items) throw new RangeError("nothing to convert")
    const placed = insert(tr, pos, "after", items), size = tr.doc.contentSize
    remove(tr, pos)
    const moved = tr.doc.contentSize - size
    return placed.slice(0, nodes ? nodes.length : 1).map(p => blockAt(tr.doc, p + moved).pos)
  })
  const whole = s.doc.resolve(from)
  return result && !side && whole.depth === 1 && whole.parent.contentSize === to - from ? compact(s, result, whole.index(0)) : result
}
export const blockCommand = (run: (s: State) => BlockResult | null): Command => (state, dispatch) =>
  tryDispatch(() => {
    const result = run(state)
    return !!result && (dispatch ? dispatch(result.tr) : true)
  })
