import { HeightIndex, estimateHeight } from "./virtual.ts"
import { expression } from "@lapisui/core/bridge"
import { ErrorBoundary, For, Text, View, type Child, type ClassValue, type RenderTarget } from "@lapisui/core"
import { batch, signal, type Signal } from "@lapisui/core/signals"
import type { Change, Decoration, Node, NodeStyle, NodeView, Rect, Selection } from "../api/index.ts"
import { requiredAt, sameAttrs, sameMarks, textblock, tree } from "./model.ts"
import { MapChain } from "./mapping.ts"
import { Decorations } from "./decorations.ts"
import { basicMark, basicNode } from "../extensions/basic.ts"
import type { MountedEditorView } from "./view.ts"
import type { Point, SurfaceSelection } from "./surface.ts"

function at<T>(items: readonly T[], index: number): T | undefined {
  return index >= 0 && index < items.length ? items[index] : undefined
}
function region(items: Signal<Child[]>) {
  return For({
    get each() {
      return items.value
    },
    children: child => child,
  })
}
type Deco = Decoration<Child>
type Widget = Extract<Deco, { type: "widget" }>
type Leaf = {
  block: Block; id: number; offset: number; length: number; atom: boolean; text: Signal<string>
  /** The text its element has; null while it is new. */
  shown: string | null
  child: Child
  names: ClassValue
  mounted: Mounted | null
  element: RenderTarget | null
}
// A node decoration on a NodeView decorates a wrapper around its root.
type Custom = { part: Part; instance: NodeView<Child>; wrapper: Child; content: Signal<Child[]>
  classes: Signal<string[]> | null; destroy(): void }
/** A rendered node. An edit moves the parts it did not reach and keeps their elements. */
type Part = {
  node: Node
  /** Offset in the block. */
  pos: number
  /** The node's decorations, and where it was in the document then. */
  start: number
  spans: Deco[]
  names: ClassValue
  style: NodeStyle | undefined
  child: Child
  items: (Leaf | Part)[]
  slot: Signal<Child[]>
  custom: Custom | null
  element: RenderTarget | null
}
type Block = {
  index: number
  node: Node
  leaves: Leaf[]
  root: Part | undefined
  children: Signal<Child[]>
  customs: Set<Custom>
  spanStart: number
  spans: Deco[]
}
function isPart(item: Leaf | Part): item is Part {
  return "items" in item
}
function move(part: Part, by: number) {
  part.pos += by
  for (const item of part.items) {
    if (isPart(item)) move(item, by)
    else item.offset += by
  }
}
function sameClass(a: ClassValue, b: ClassValue): boolean {
  if (a === b || (!a && !b)) return true
  if (!a || !b || typeof a === "string" || typeof b === "string") return false
  return a.length === b.length && a.every((x, i) => sameClass(x, b[i]))
}
function sameStyle(a: NodeStyle | undefined, b: NodeStyle | undefined) {
  if (!a || !b) return a === b
  const x = Object.entries(a), y = new Map<string, unknown>(Object.entries(b))
  return x.length === y.size && x.every(([k, v]) => y.has(k) && y.get(k) === v)
}
/** The decorations inside each child of a container; those on it or between its children are its own. */
function share(n: Node, start: number, spans: Deco[]) {
  const inside = new Map<number, Deco[]>()
  // Decorations reach the atoms in a paragraph too.
  if (!n.childCount) return inside
  const outer = tree(n), end = start + n.contentSize
  // Decorations come mostly in order: the child of the last one, or the next, has most of them.
  let near = 0, low = 0, high = -1
  const locate = (pos: number) => {
    if (pos >= high && high >= 0 && near + 1 < outer.childCount) {
      low = high
      high += outer.child(++near).nodeSize
    }
    if (pos < low || pos >= high) {
      near = outer.locate(pos)
      low = outer.offset(near)
      high = low + outer.child(near).nodeSize
    }
    return near
  }
  const put = (i: number, d: Deco) => {
    const list = inside.get(i)
    if (list) list.push(d)
    else inside.set(i, [d])
  }
  for (const d of spans) {
    if (d.type === "widget") {
      if (d.pos <= start || d.pos >= end) continue
      const i = locate(d.pos - start)
      if (low !== d.pos - start) put(i, d)
    } else if (d.from < end && d.to > start) {
      const last = outer.locate(Math.min(d.to, end) - start - 1)
      for (let i = locate(Math.max(0, d.from - start)); i <= last; i++) put(i, d)
    }
  }
  return inside
}
/** The height of blocks that are not rendered. */
type Gap = { size: Signal<number> }
function sameSpans(a: Deco[], b: Deco[], shift: number) {
  return a.length === b.length && a.every((d, i) => {
    const e = requiredAt(b, i)
    if (d.type === "widget")
      return e.type === "widget" && d.key === e.key && d.side === e.side && d.pos + shift === e.pos
    return e.type === d.type && d.className === e.className && d.from + shift === e.from && d.to + shift === e.to
  })
}
/** The classes that decorations give all of a paragraph's content; null when one reaches only a part of it. */
function covering(spans: Deco[], from: number, to: number): string | null {
  const names: string[] = []
  for (const d of spans) {
    if (d.type === "widget") return null
    if (d.from >= to || d.to <= from) continue
    if (d.type === "node" ? d.from >= from : d.from > from || d.to < to) return null
    if (d.type === "inline") names.push(d.className)
  }
  return names.join("\n")
}
type Mounted = { pos: number; child: Child; destroy(): void }
// Bound each glyph payload well below the transport record limit without
// splitting a grapheme. Document offsets remain UTF-16 across leaf seams.
const leafLimit = 8192
function partition(text: string, offset: number, cuts: Set<number>) {
  if (text.length <= leafLimit) return
  const segments = new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text)
  let start = 0
  while (start + leafLimit < text.length) {
    const edge = segments.containing(start + leafLimit)!
    start = edge.index > start ? edge.index : edge.index + edge.segment.length
    cuts.add(offset + start)
  }
}
function plain(n: Node) {
  return textblock(n) && (!n.childCount || (n.childCount === 1 && n.child(0).text !== null))
}
function marks(n: Node) {
  return n.childCount ? n.child(0).marks : []
}
export class DocView {
  readonly view: MountedEditorView
  readonly stats = { blocks: 0, leaves: 0, examined: 0 }
  readonly blocks = signal<Block[]>([])
  private readonly ids = new Map<number, Leaf>()
  private readonly retired = new Map<number, Leaf>()
  private readonly widgets = new Map<string, Mounted>()
  private selected: NodeView<Child> | undefined
  private decorations: Deco[] = []
  private readonly retained = new Decorations<Child>()
  winStart = 0
  winEnd = 0
  /** Rendered outside the window: the ends of the selection. The surface has no other place for what is typed there. */
  private pins: number[] = []
  private readonly rows = signal<(Block | Gap)[]>([])
  private readonly gaps: Gap[] = []
  private scrollTop = 0
  private height = 0
  private heights: HeightIndex | undefined
  private readonly top = signal(0)
  private readonly bottom = signal(0)
  setViewport(scrollTop: number, viewportHeight: number) {
    this.scrollTop = Math.max(0, scrollTop)
    this.height = Math.max(0, viewportHeight)
    if (!this.view.composing) this.update()
  }
  /** Renders what is around a position that the page is about to scroll to. `ahead`: all the page will show, as nothing more is rendered during a composition. */
  reveal(pos: number, ahead = false) {
    const { heights } = this
    if (!heights || this.view.composing) return false
    const i = tree(this.view.state.doc).locate(pos)
    if (ahead ? heights.prefixSum(i + 1) > this.scrollTop && heights.prefixSum(i) < this.scrollTop + this.height : i >= this.winStart && i < this.winEnd) return false
    this.center(i)
    this.update()
    return true
  }
  private center(i: number) {
    const heights = this.heights!
    this.scrollTop = Math.max(0, (heights.prefixSum(i) + heights.prefixSum(i + 1) - this.height) / 2)
  }
  private updating = false
  /** Node views made since the block being updated was started. */
  private made: Custom[] = []
  /** Asked for each leaf that is mounted. They are mounted in order, so the last one answers for all of them. */
  hasPendingRefs() {
    const blocks = this.blocks.peek()
    for (let i = blocks.length - 1; i >= 0; i--) {
      const { leaves } = requiredAt(blocks, i)
      for (let k = leaves.length - 1; k >= 0; k--) {
        const leaf = requiredAt(leaves, k)
        if (!leaf.id || (leaf.shown !== null && leaf.shown !== leaf.text.peek())) return true
      }
    }
    return false
  }
  constructor(view: MountedEditorView) {
    this.view = view
    this.height = view.options.viewport ?? 0
    const { selection } = view.state, doc = tree(view.state.doc)
    if (!this.height || selection.type === "all" || !doc.childCount) return
    const heights = this.heights = new HeightIndex(doc)
    const i = Math.min(doc.locate(selection.type === "node" ? selection.anchor : selection.head), doc.childCount - 1)
    this.scrollTop = Math.max(0, heights.prefixSum(i) - this.height / 2)
  }
  content() {
    const rows = this.rows
    const pad = (size: Signal<number>) => expression(() =>
      size.value ? View({ style: { height: size.value } }) : null)
    return [pad(this.top), For({
      get each() {
        return rows.value
      },
      children: row => ("size" in row ? pad(row.size) : ErrorBoundary({
        children: region(row.children),
        fallback: (error, reset) => {
          queueMicrotask(() => this.fail(row, error, reset))
          return null
        },
      })),
    }), pad(this.bottom)]
  }
  /** The rendered block `i` of the document. */
  private block(i: number) {
    return this.find(this.blocks.peek(), this.winStart, this.winEnd, this.pins, i)
  }
  private find(blocks: readonly Block[], start: number, end: number, pins: readonly number[], i: number) {
    if (i >= start && i < end) return at(blocks, i - start)
    const pin = pins.indexOf(i)
    return pin < 0 ? undefined : at(blocks, end - start + pin)
  }
  /** Blocks, window first, in the order of the document with the gaps between them. */
  private arrange(blocks: Block[], heights: HeightIndex | undefined) {
    const rows: (Block | Gap)[] = []
    let next = -1, gaps = 0
    for (const block of this.pins.length ? [...blocks].sort((a, b) => a.index - b.index) : blocks) {
      if (heights && next >= 0 && block.index > next) {
        const gap = (this.gaps[gaps++] ??= { size: signal(0) })
        gap.size.value = heights.prefixSum(block.index) - heights.prefixSum(next)
        rows.push(gap)
      } else if (next < 0) this.top.value = heights?.prefixSum(block.index) ?? 0
      rows.push(block)
      next = block.index + 1
    }
    this.bottom.value = heights ? heights.totalHeight() - heights.prefixSum(next) : 0
    const old = this.rows.peek()
    if (rows.length !== old.length || rows.some((r, i) => r !== old[i])) this.rows.value = rows
  }
  start(block: Block) {
    return tree(this.view.state.doc).offset(block.index)
  }
  private leaf(
    block: Block,
    offset: number,
    text: string | null,
    child: Child,
    names: ClassValue,
    length = 1,
    node: Node | null = null,
    mounted: Mounted | null = null,
  ): Leaf {
    const surface = this.view.surface
    this.reshaped = true
    const leaf: Leaf = {
      block,
      id: 0,
      offset,
      length: text?.length ?? length,
      atom: text === null,
      text: signal(text ?? ""),
      shown: null,
      child: null,
      names,
      mounted,
      element: null,
    }
    this.stats.leaves++
    const ref = (element: RenderTarget) => {
      const pending = leaf.id === 0
      leaf.id = surface.identity(element, leaf.atom)
      leaf.element = element
      this.ids.set(leaf.id, leaf)
      if (pending && !this.updating) this.view.onLeafMounted()
    }
    const platform = this.view.platform
    if (text === null) leaf.child = platform.element("atom", node, { ref, use: surface.atomic, class: names, children: child })
    else leaf.child = platform.element("text", node, { ref, class: names, children: expression(() => {
      const value = leaf.text.value
      if (leaf.shown !== value) {
        const late = leaf.shown !== null
        leaf.shown = value
        // In a batch the surface may ask to commit before this text is in place; it does so again now.
        if (late && leaf.id && !this.updating) this.view.onLeafMounted()
      }
      return value
    }) })
    return leaf
  }
  private widget(block: Block, w: Widget, offset: number, prior: readonly (Leaf | Part)[] = []): Leaf {
    let mounted = this.widgets.get(w.key)
    if (!mounted) {
      const entry: Mounted = {
        pos: w.pos,
        child: null,
        destroy: () => {
          entry.pos = -1
          w.destroy?.()
        },
      }
      entry.child = w.render(this.view, () => (entry.pos < 0 ? undefined : entry.pos))
      this.widgets.set(w.key, entry)
      mounted = entry
    }
    mounted.pos = w.pos
    for (const item of prior) if (!isPart(item) && item.mounted === mounted) {
      item.offset = offset
      return item
    }
    return this.leaf(block, offset, null, mounted.child, undefined, 0, null, mounted)
  }
  private textNames(child: Node, from: number, to: number, spans: Deco[]): ClassValue {
    const opts = this.view.options
    return [
      opts.nodeClass?.(child),
      ...child.marks.map(m => opts.markClass?.(m) ?? basicMark(m.type).class),
      ...spans.filter(d => d.type === "inline" && d.from <= from && d.to >= to)
        .map(d => (d.type === "inline" ? d.className : "")),
    ]
  }
  /** Only text changed in a paragraph of several runs: each element stays and takes its new text. */
  private rerun(part: Part, n: Node, start: number, spans: Deco[]) {
    const from = start + 1, to = start + n.nodeSize - 1, count = n.childCount
    if (!count || part.custom || part.node.childCount !== count) return false
    const now = covering(spans, from, to)
    if (now === null) return false
    // With other decorations a run that kept its text may look different.
    const alike = covering(part.spans, part.start + 1, part.start + part.node.nodeSize - 1) === now
    const places: [Leaf | Part, number][] = [], texts: [Leaf, string][] = []
    let offset = 1
    const empty = () => {
      const leaf = part.items[places.length]
      if (leaf && !isPart(leaf)) places.push([leaf, offset])
    }
    for (let i = 0; i < count; i++) {
      const child = n.child(i), old = part.node.child(i)
      if (i === 0 && !child.text) empty()
      const item = part.items[places.length]
      if (!item) return false
      if (child.text === null) {
        if (child !== old || !alike || !isPart(item)) return false
      } else {
        if (old.text === null || isPart(item) || item.mounted || item.atom || child.nodeSize > leafLimit || old.nodeSize > leafLimit) return false
        if (child !== old || !alike) {
          if (!sameClass(item.names, this.textNames(child, start + offset, start + offset + child.nodeSize, spans))) return false
        }
        if (child !== old) {
          texts.push([item, child.text])
        }
      }
      places.push([item, offset])
      offset += child.nodeSize
      if (child.text === null && (i + 1 === count || !n.child(i + 1).text)) empty()
    }
    if (places.length !== part.items.length) return false
    for (const [item, at] of places) {
      if (isPart(item)) {
        move(item, part.pos + at - item.pos)
        item.start = start + at
        item.spans = spans
      } else item.offset = part.pos + at
    }
    for (const [leaf, text] of texts) {
      leaf.length = text.length
      leaf.text.value = text
      this.stats.leaves++
    }
    return true
  }
  /** Only the text of a paragraph changed: its element takes the new text. */
  private retext(part: Part, n: Node, start: number, spans: Deco[]) {
    if (n.childCount > 1) return this.rerun(part, n, start, spans)
    const leaf = part.items.length === 1 ? part.items[0] : undefined
    if (!leaf || isPart(leaf) || part.custom || !plain(n) || !plain(part.node) || n.contentSize > leafLimit ||
        !sameMarks(marks(n), marks(part.node))) return false
    const from = start + 1, to = start + n.nodeSize - 1
    if (spans.some(d => d.type === "widget" || (d.type === "inline" && d.from < to && d.to > from && (d.from > from || d.to < to))))
      return false
    if (n.childCount && part.node.childCount && !sameClass(leaf.names, this.textNames(n.child(0), from, to, spans))) return false
    if (!n.childCount !== !part.node.childCount && spans.some(d => d.type === "inline")) return false
    leaf.length = n.contentSize
    leaf.text.value = n.childCount ? n.child(0).text! : ""
    this.stats.leaves++
    return true
  }
  private texts(block: Block, n: Node, pos: number, start: number, spans: Deco[], prior: Part | undefined) {
    const items: (Leaf | Part)[] = []
    const widgets = spans.filter((d): d is Widget => d.type === "widget").sort((a, b) => a.side - b.side)
    const insert = (at: number) => {
      for (const w of widgets) if (w.pos === start + at) items.push(this.widget(block, w, pos + at))
    }
    const old = prior ? prior.items.filter(isPart) : []
    let offset = 1
    if (!n.childCount || !n.child(0).text) items.push(this.leaf(block, pos + 1, "", null, undefined))
    for (let i = 0; i < n.childCount; i++) {
      const child = n.child(i),
        end = offset + child.nodeSize
      insert(offset)
      if (child.text !== null) {
        const cuts = new Set<number>([end])
        partition(child.text, offset, cuts)
        for (const d of spans) {
          const edges = d.type === "widget" ? [d.pos] : [d.from, d.to]
          for (const p of edges) if (p > start + offset && p < start + end) cuts.add(p - start)
        }
        let a = offset
        for (const b of Array.from(cuts).sort((x, y) => x - y)) {
          if (a !== offset) insert(a)
          items.push(this.leaf(block, pos + a, child.text.slice(a - offset, b - offset), null,
            this.textNames(child, start + a, start + b, spans), 1, child))
          a = b
        }
      } else {
        const same = old.findIndex(p => p.node === child)
        const from = same >= 0 ? same : old.findIndex(p => p.node.type === child.type)
        items.push(this.node(block, child, pos + offset, start + offset, spans, from >= 0 ? old.splice(from, 1)[0] : undefined, true))
        if (i + 1 === n.childCount || !n.child(i + 1).text) items.push(this.leaf(block, pos + end, "", null, undefined))
      }
      offset = end
    }
    insert(offset)
    return items
  }
  private parts(block: Block, n: Node, pos: number, start: number, spans: Deco[], prior: Part | undefined, fresh: boolean) {
    const items: (Leaf | Part)[] = []
    const widgets = new Map<number, Widget[]>()
    for (const d of spans) if (d.type === "widget") {
      const list = widgets.get(d.pos)
      if (list) list.push(d)
      else widgets.set(d.pos, [d])
    }
    // Widget elements may be used again only under the element that has them.
    const had = prior && !fresh ? prior.items.filter(i => !isPart(i)) : []
    const insert = (at: number) => {
      const list = widgets.get(start + at)
      if (list) for (const w of list.sort((a, b) => a.side - b.side)) items.push(this.widget(block, w, pos + at, had))
    }
    const inside = share(n, start + 1, spans)
    const old = prior ? prior.items.filter(isPart) : []
    const count = n.childCount, most = Math.min(old.length, count)
    let head = 0, tail = 0
    while (head < most && old[head]!.node === n.child(head)) head++
    while (tail < most - head && old[old.length - tail - 1]!.node === n.child(count - tail - 1)) tail++
    let offset = 1
    for (let i = 0; i < count; i++) {
      const child = n.child(i)
      insert(offset)
      const from = i >= count - tail ? i + old.length - count : i < old.length - tail ? i : -1
      items.push(this.node(block, child, pos + offset, start + offset, inside.get(i) ?? [], at(old, from), fresh))
      offset += child.nodeSize
    }
    if (n.spec.content) insert(offset)
    return items
  }
  private node(block: Block, n: Node, pos: number, start: number, spans: Deco[], prior: Part | undefined, fresh: boolean): Part {
    if (prior && !fresh && prior.node === n && sameSpans(prior.spans, spans, start - prior.start)) {
      if (prior.pos !== pos) move(prior, pos - prior.pos)
      prior.start = start
      prior.spans = spans
      return prior
    }
    const view = this.view,
      opts = view.options,
      outer = spans.filter(d => d.type === "node" && d.from === start && d.to === start + n.nodeSize),
      classes = outer.map(d => (d.type === "node" ? d.className : "")),
      spec = basicNode(n),
      names = [opts.nodeClass?.(n) ?? spec.class, ...classes],
      style = opts.nodeStyle?.(n),
      factory = opts.nodeViews?.[n.type]
    const alike = prior !== undefined && prior.node.type === n.type && sameClass(prior.names, names)
    const settle = (part: Part) => {
      if (part.pos !== pos) move(part, pos - part.pos)
      part.node = n
      part.start = start
      part.spans = spans
      return part
    }
    const container = !!n.spec.content && !textblock(n)
    // An element stays when all it was made from is the same.
    const stays = alike && !fresh && !factory && !prior.custom && sameAttrs(prior.node.attrs, n.attrs) && sameStyle(prior.style, style)
    if (stays && textblock(n) && this.retext(prior, n, start, spans)) return settle(prior)
    let custom = factory && prior?.custom && prior.node.type === n.type && !prior.custom.classes === !classes.length &&
      prior.custom.instance.update?.(n, outer) ? prior.custom : null
    if (custom && prior && alike && !fresh && !n.spec.content) {
      if (custom.classes) custom.classes.value = classes
      this.stats.leaves++
      return settle(prior)
    }
    if (pos === 0) this.stats.blocks++
    const keeps = !fresh && (custom !== null || (stays && container))
    const part: Part = keeps && prior ? settle(prior) : {
      node: n, pos, start, spans, names, style, child: null, items: [], slot: signal<Child[]>([]), custom: null, element: null,
    }
    part.names = names
    part.style = style
    const items = textblock(n)
      ? this.texts(block, n, pos, start, spans, prior)
      : this.parts(block, n, pos, start, spans, prior, !keeps)
    const kids = items.map(i => i.child)
    const other = kids.length !== part.items.length || items.some((item, i) => item !== part.items[i])
    if (other) this.reshaped = true
    part.items = items
    if (custom) {
      custom.part = part
      if (other) custom.content.value = kids
      if (custom.classes) custom.classes.value = classes
    } else if (factory) {
      const slot = signal(kids)
      let alive = true
      const made: { custom: Custom | null } = { custom: null }
      const instance = factory(
        n,
        view,
        () => (alive ? this.start(block) + (made.custom?.part ?? part).pos : undefined),
        n.spec.content ? region(slot) : null,
        outer,
      )
      const decorated = classes.length ? signal(classes) : null
      const wrapper = instance.interactive || decorated
        ? View({
            ...(instance.interactive ? { use: view.surface.interactive } : {}),
            ...(decorated ? { get class() { return decorated.value } } : {}),
            children: instance.root,
          })
        : instance.root
      custom = made.custom = {
        part,
        instance,
        wrapper,
        classes: decorated,
        content: slot,
        destroy() {
          if (alive) {
            alive = false
            instance.destroy?.()
          }
        },
      }
      this.made.push(custom)
    }
    part.custom = custom
    if (custom) part.child = custom.wrapper
    else if (keeps) {
      if (other) part.slot.value = kids
    } else if (spec.component) part.child = spec.component()
    else {
      part.slot = signal(kids)
      part.child = view.platform.element("block", n, {
        ref: element => void (part.element = element), class: names, ...(style ? { style } : {}),
        children: container ? region(part.slot) : kids,
      })
    }
    if (!n.spec.content) {
      const leaf = this.leaf(block, pos, null, part.child, names, 1, n)
      part.items = [leaf]
      part.child = leaf.child
    }
    return part
  }
  /** Whether the block being updated has a leaf or an element that it did not have, or lost one. */
  private reshaped = false
  /** Lists what the block has now; what it no longer has ends. */
  private collect(block: Block, rows: readonly (Leaf | Part)[]) {
    const before = block.leaves, customs = new Set<Custom>()
    const leaves: Leaf[] = []
    const walk = (items: readonly (Leaf | Part)[]) => {
      for (const item of items) {
        if (isPart(item)) {
          if (item.custom) customs.add(item.custom)
          walk(item.items)
        } else leaves.push(item)
      }
    }
    walk(rows)
    block.leaves = leaves
    const live = new Set(leaves)
    for (const leaf of before) if (!live.has(leaf) && this.ids.delete(leaf.id)) this.retired.set(leaf.id, leaf)
    for (const c of block.customs) if (!customs.has(c)) this.disposeCustom(c)
    block.customs = customs
  }
  private clear(block: Block) {
    for (const leaf of block.leaves) {
      if (this.ids.delete(leaf.id)) this.retired.set(leaf.id, leaf)
    }
    block.leaves = []
  }
  /** What stands for a block: its node, and the widgets before and after it. */
  private draw(block: Block, start: number, prior: Part | undefined, fresh: boolean) {
    const { node, spans } = block, end = start + node.nodeSize
    const root = this.node(block, node, 0, start, spans, prior, fresh)
    const rows: (Leaf | Part)[] = []
    const edge = spans.filter((d): d is Widget => d.type === "widget" && (d.pos === start || d.pos === end))
    for (const w of edge) if (w.pos === start) rows.push(this.widget(block, w, 0))
    rows.push(root)
    for (const w of edge) if (w.pos === end) rows.push(this.widget(block, w, node.nodeSize))
    block.root = root
    return rows
  }
  private place(block: Block, rows: readonly (Leaf | Part)[]) {
    const shown = block.children.peek()
    if (rows.length !== shown.length || rows.some((r, i) => r.child !== shown[i])) {
      block.children.value = rows.map(r => r.child)
      this.reshaped = true
    }
    if (this.reshaped) this.collect(block, rows)
  }
  /** One block that cannot be drawn does not take the others, or the document, with it. */
  private broken(block: Block) {
    const { node } = block, { brokenBlock } = this.view.options
    block.root = undefined
    return [this.leaf(block, 0, null, brokenBlock ? brokenBlock(node) : Text({ children: "This block cannot be shown." }), undefined, node.nodeSize, node)]
  }
  private attempt(block: Block, start: number, prior: Part | undefined, fresh: boolean) {
    this.made = []
    try {
      return this.draw(block, start, prior, fresh)
    } catch (error) {
      for (const custom of this.made) {
        try { custom.destroy() } catch (cleanupError) { this.view.report(cleanupError, block.node.type) }
      }
      this.view.report(error, block.node.type)
      return null
    }
  }
  /** Whether what stands at a position is a block that could not be drawn. */
  brokenAt(pos: number) {
    const doc = tree(this.view.state.doc)
    if (pos < 0 || pos >= doc.contentSize) return false
    const block = this.block(doc.locate(pos))
    return !!block && !block.root
  }
  /** A block failed while its elements were made, or in an effect of theirs. */
  private fail(block: Block, error: unknown, reset: () => void) {
    if (!this.blocks.peek().includes(block)) return
    this.view.report(error, block.node.type)
    this.reshaped = false
    this.place(block, this.broken(block))
    reset()
    this.view.onLeafMounted()
  }
  /** The rendered node at an offset of its block. */
  private partAt(block: Block | undefined, offset: number): Part | undefined {
    let part = block?.root
    while (part && part.pos !== offset)
      part = part.items.find((i): i is Part => isPart(i) && i.pos <= offset && offset < i.pos + i.node.nodeSize)
    return part
  }
  acknowledgeCommit() {
    if (!this.retired.size) return
    const active = this.view.composingLeaves()
    if (!active.size) this.retired.clear()
    else for (const id of this.retired.keys()) if (!active.has(id)) this.retired.delete(id)
  }
  private disposeCustom(c: Custom, errors?: unknown[]) {
    if (this.selected === c.instance) {
      const selected = this.selected
      this.selected = undefined
      try { selected.select?.(false) } catch (error) { if (errors) errors.push(error); else this.view.report(error) }
    }
    try { c.destroy() } catch (error) { if (errors) errors.push(error); else this.view.report(error) }
  }
  private release(block: Block, detached = false, errors?: unknown[]) {
    if (detached && !this.view.isMounted()) {
      for (const leaf of block.leaves) this.ids.delete(leaf.id)
      block.leaves = []
    } else this.clear(block)
    for (const c of block.customs) this.disposeCustom(c, errors)
    block.customs.clear()
  }
  destroy() {
    const errors: unknown[] = []
    for (const b of this.blocks.peek()) this.release(b, false, errors)
    for (const w of this.widgets.values()) {
      try { w.destroy() } catch (error) { errors.push(error) }
    }
    this.widgets.clear()
    this.retired.clear()
    this.blocks.value = []
    this.rows.value = []
    if (errors.length === 1) throw errors[0]
    if (errors.length > 1) throw new AggregateError(errors, "Editor view cleanup failed")
  }
  update(change?: Change, force = false) {
    this.updating = true
    try {
      this.updateInner(change, force)
    } finally {
      this.updating = false
    }
  }
  private updateInner(change?: Change, force = false) {
    const doc = tree(this.view.state.doc),
      previous = this.blocks.peek()
    const touched = new Set<number>()
    if (change?.mapping instanceof MapChain) for (const [k, s] of change.steps.entries()) {
      let a = s.type === "attr" ? s.pos : s.from,
        b = s.type === "attr" ? s.pos : s.to
      // Step endpoints are pre-step. Convert the end to post-step
      // coordinates before applying the remaining mapping groups.
      const mapping = change.mapping
      for (const r of requiredAt(mapping.groups, k)) b += r.length - (r.to - r.from)
      if (k + 1 < change.steps.length) {
        const tail = mapping.slice(k + 1)
        a = tail.map(a, -1)
        b = tail.map(b, 1)
      }
      const lo = doc.locate(Math.min(a, doc.contentSize)),
        hi = doc.locate(Math.min(Math.max(a, b - 1), doc.contentSize))
      for (let i = lo; i <= hi && i < doc.childCount; i++) touched.add(i)
    }
    const oldStart = this.winStart, oldEnd = this.winEnd, oldPins = this.pins
    const wasWindowed = !!this.heights
    const windowed = this.height > 0 && doc.childCount >= 80
    if (!windowed) this.heights = undefined
    else if (this.heights?.count !== doc.childCount) this.heights = new HeightIndex(doc)
    else for (const i of touched) this.heights.update(i, estimateHeight(doc.child(i)))
    const heights = this.heights
    let cursorBlock = -1
    if (heights && change) {
      const sel = change.selection
      // Without a scroll to the caret the window stays: the page still shows what it showed.
      if (this.view.following && sel.type === "text" && sel.anchor === sel.head) {
        cursorBlock = doc.locate(sel.head)
        if (cursorBlock < oldStart || cursorBlock >= oldEnd) this.center(cursorBlock)
      }
    }
    let first = heights ? heights.indexAtOffset(this.scrollTop - 600) : 0
    let endIndex = heights ? heights.indexAtOffset(this.scrollTop + this.height + 600) + 1 : doc.childCount
    if (cursorBlock >= 0) {
      if (cursorBlock < first) first = Math.max(0, cursorBlock - 8)
      if (cursorBlock >= endIndex) endIndex = Math.min(doc.childCount, cursorBlock + 9)
    }
    this.winStart = first
    this.winEnd = endIndex
    const pinned = new Set<number>()
    if (heights) {
      const clamp = (i: number) => Math.max(0, Math.min(i, doc.childCount - 1))
      const caret = this.view.state.selection
      if (caret.type === "text") {
        const a = clamp(doc.locate(caret.anchor)), b = clamp(doc.locate(caret.head))
        const lo = Math.min(a, b), hi = Math.max(a, b)
        if (hi - lo <= 32) for (let i = lo; i <= hi; i++) pinned.add(i)
        else { pinned.add(lo); pinned.add(hi) }
        if (caret.blocks && caret.blocks.length <= 32)
          for (const pos of caret.blocks) pinned.add(clamp(doc.locate(pos)))
      } else if (caret.type === "node") {
        pinned.add(clamp(doc.locate(caret.anchor)))
      }
      for (const id of this.view.composingLeaves()) {
        const leaf = this.ids.get(id) ?? this.retired.get(id)
        if (leaf) pinned.add(clamp(leaf.block.index))
      }
    }
    const pins = [...pinned].filter(i => i < first || i >= endIndex).sort((a, b) => a - b)
    this.pins = pins
    const structural = oldStart !== first || oldEnd !== endIndex ||
      pins.length !== oldPins.length || pins.some((p, i) => p !== oldPins[i]) ||
      (change !== undefined && change.before.doc.childCount !== doc.childCount)
    const sliding = windowed || wasWindowed

    const input: Deco[] = []
    for (const plugin of this.view.options.plugins ?? []) {
      try {
        for (const d of plugin.decorations?.(this.view.state) ?? []) input.push(d)
      } catch (error) {
        this.view.report(error)
      }
    }
    const next = this.retained.update(input, change?.mapping)
    const decorated = this.decorations.length || next.length
    this.decorations = next
    // Only what touches the rendered window matters below; a long document can carry thousands of spans.
    const from = doc.offset(first), to = endIndex === doc.childCount ? doc.contentSize : doc.offset(endIndex)
    const parts = [[from, to], ...pins.map(i => [doc.offset(i), doc.offset(i) + doc.child(i).nodeSize])] as [number, number][]
    const near = heights
      ? next.filter(d => parts.some(([a, b]) => (d.type === "widget" ? d.pos >= a && d.pos <= b : d.from < b && d.to > a)))
      : next
    const mounts = new Map<string, Widget>()
    for (const d of near) if (d.type === "widget") mounts.set(d.key, d)
    for (const [key, w] of this.widgets) {
      const span = mounts.get(key)
      if (span && (!heights || parts.some(([a, b]) => span.pos >= a && (span.pos < b || b === doc.contentSize))))
        w.pos = span.pos
      else {
        this.widgets.delete(key)
        try { w.destroy() } catch (error) { this.view.report(error) }
      }
    }
    batch(() => {
      const blocks = structural ? new Array<Block>(endIndex - first + pins.length) : previous
      let suffix = 0
      const shift = previous.length - doc.childCount
      if (structural && sliding) {
        for (const block of previous)
          if ((block.index < first || block.index >= endIndex) && !pins.includes(block.index)) this.release(block, true)
      } else if (structural) {
        while (
          suffix < Math.min(previous.length, doc.childCount) &&
          requiredAt(previous, previous.length - suffix - 1).node === doc.child(doc.childCount - suffix - 1)
        )
          suffix++
        for (let i = doc.childCount - suffix; i < previous.length - suffix; i++) this.release(requiredAt(previous, i))
      }
      const visit = (i: number) => {
        this.stats.examined++
        const node = doc.child(i)
        const prior = sliding ? this.find(previous, oldStart, oldEnd, oldPins, i) :
          i >= doc.childCount - suffix
            ? at(previous, i + shift)
            : i < previous.length - suffix
              ? at(previous, i)
              : undefined
        const block: Block = prior ?? {
          index: i,
          node,
          leaves: [],
          root: undefined,
          children: signal<Child[]>([]),
          customs: new Set(),
          spanStart: 0,
          spans: [],
        }
        block.index = i
        blocks[i >= first && i < endIndex ? i - first : endIndex - first + pins.indexOf(i)] = block
        const start = doc.offset(i),
          end = start + node.nodeSize
        const spans = near.filter(d =>
          d.type === "widget"
            ? d.pos >= start && (d.pos < end || (end === doc.contentSize && d.pos === end))
            : d.from < end && d.to > start,
        )
        const unchanged = sameSpans(block.spans, spans, start - block.spanStart)
        block.spanStart = start
        block.spans = spans
        if (prior && block.node === node && !force && unchanged) return
        block.node = node
        this.reshaped = false
        // An update that went wrong may leave parts half changed: a new rendering has none of them.
        this.place(block, this.attempt(block, start, block.root, force) ?? this.attempt(block, start, undefined, true) ?? this.broken(block))
      }
      if (!structural && !force && !decorated && change?.mapping instanceof MapChain) {
        for (const i of touched) if ((i >= first && i < endIndex) || pins.includes(i)) visit(i)
      } else {
        for (let i = first; i < endIndex; i++) visit(i)
        for (const i of pins) visit(i)
      }
      if (structural) this.blocks.value = blocks
      this.arrange(blocks, heights)
    })
    if (structural || this.retired.size) this.view.redrawn()
  }
  rendered() {
    const doc = tree(this.view.state.doc), end = this.winStart + this.blocks.peek().length - this.pins.length
    return { from: doc.offset(this.winStart), to: end < doc.childCount ? doc.offset(end) : doc.contentSize }
  }
  /** The box of a rendered node, in window coordinates. */
  nodeRect(pos: number): Rect | null {
    const doc = tree(this.view.state.doc)
    if (pos < 0 || pos >= doc.contentSize) return null
    const i = doc.locate(pos)
    const block = this.block(i)
    const part = this.partAt(block, pos - doc.offset(i)), leaf = part?.items[0]
    const target = block && !block.root ? block.leaves[0]?.element : part?.element ?? (part && !part.node.spec.content && leaf && !isPart(leaf) ? leaf.element : null)
    const box = target?.getBoundingClientRect()
    return box ? { left: box.left, top: box.top, right: box.right, bottom: box.bottom } : null
  }
  /** Whether the leaf is a part of what is shown, and not of an earlier render. */
  shows(id: number) {
    return this.ids.has(id)
  }
  leafAt(id: number) {
    const leaf = this.ids.get(id) ?? this.retired.get(id)
    if (!leaf) throw new RangeError("Detached editor leaf " + id)
    return leaf
  }
  /** The position of a point that is in the document as it is rendered now; null: its leaf is gone, or shorter. */
  posInLeaf(p: Point): number | null {
    const l = this.ids.get(p.leaf)
    return l && p.offset <= l.length ? this.posAtPoint(p) : null
  }
  posAtPoint(p: Point) {
    const l = this.leafAt(p.leaf)
    if (this.ids.has(p.leaf)) return this.start(l.block) + l.offset + p.offset
    const blocks = this.blocks.peek()
    if (this.heights) return this.start(l.block) + l.offset + p.offset
    const block = blocks.length ? at(blocks, Math.min(l.block.index, blocks.length - 1)) : undefined
    if (!block) return 0
    const offset = Math.min(block.node.nodeSize - 1, Math.max(l.atom ? 0 : 1, l.offset + p.offset))
    return this.start(block) + offset
  }
  pointAtPos(pos: number, bias = 1): Point {
    const found = this.textAt(pos, bias)
    if (!found) throw new RangeError("Document has no text leaves")
    return found
  }
  /** The nearest place in text; null in a document of dividers and pictures alone. */
  textAt(pos: number, bias = 1): Point | null {
    const doc = tree(this.view.state.doc)
    pos = Math.max(0, Math.min(pos, doc.contentSize))
    const i = doc.locate(pos),
      offset = pos - doc.offset(i)
    let found: Point | undefined
    for (const leaf of this.block(i)?.leaves ?? []) {
      if (leaf.atom || offset < leaf.offset || offset > leaf.offset + leaf.length) continue
      found = { leaf: leaf.id, offset: offset - leaf.offset }
      if (bias < 0 || offset < leaf.offset + leaf.length) break
    }
    if (found) return found
    let distance = Infinity
    for (const block of this.blocks.peek()) {
      const start = this.start(block)
      for (const leaf of block.leaves) {
        if (leaf.atom) continue
        const local = pos - start - leaf.offset
        const at = Math.max(0, Math.min(local, leaf.length))
        const gap = Math.abs(local - at)
        if (gap < distance || (gap === distance && bias > 0)) {
          distance = gap
          found = { leaf: leaf.id, offset: at }
        }
      }
    }
    return found ?? null
  }
  toSurface(sel: Selection): SurfaceSelection | null {
    const doc = tree(this.view.state.doc)
    const i = sel.type === "all" ? 0 : doc.locate(sel.anchor)
    const block = this.block(i)
    const offset = sel.type === "all" ? 0 : sel.anchor - doc.offset(i)
    const selected = sel.type === "node" ? this.partAt(block, offset)?.custom?.instance : undefined
    if (this.selected !== selected) {
      this.selected?.select?.(false)
      selected?.select?.(true)
      this.selected = selected
    }
    if (sel.type === "node") {
      const atom = block?.leaves.find(l => l.offset === offset && l.atom && l.length)
      if (atom) return { node: atom.id }
    }
    if (!this.blocks.peek().some(b => b.leaves.some(l => !l.atom))) {
      const atom = at(this.blocks.peek(), 0)?.leaves.find(l => l.length)
      if (atom) return { node: atom.id }
    }
    if (sel.type === "text") return { anchor: this.pointAtPos(sel.anchor), head: this.pointAtPos(sel.head) }
    const leaves = this.blocks
      .peek()
      .flatMap(b => b.leaves)
      .filter(l => !l.atom)
    if (!leaves.length) return null
    const last = requiredAt(leaves, leaves.length - 1)
    return { anchor: { leaf: requiredAt(leaves, 0).id, offset: 0 }, head: { leaf: last.id, offset: last.length } }
  }
}
