import { checkAttributes, checkWidth } from "../extensions/constraints.ts"
import { sameAttrs, sameType as sameMark } from "../api/model.ts"
import { ChunkTree } from "./chunk.ts"
import type {
  Attribute,
  Attrs,
  Doc,
  Mark,
  Node,
  NodeJSON,
  NodeSpec,
  Position,
  Scalar,
  Schema,
  SchemaSpec,
  Slice,
} from "../api/index.ts"

export function requireValid(ok: unknown, reason: string): asserts ok {
  if (!ok) throw new RangeError(reason)
}
export function requiredAt<T>(items: readonly T[], index: number): T {
  const item = items[index]
  if (item === undefined) throw new RangeError("missing item at index " + index)
  return item
}
export { sameAttrs, sameMark }
export function sameMarks(a: readonly Mark[], b: readonly Mark[]) {
  return a.length === b.length && a.every((m, i) => sameMark(m, requiredAt(b, i)))
}
function attributes(spec: Readonly<Record<string, Attribute>> = {}, input: Attrs = {}, keep = false): Attrs {
  requireValid(input && typeof input === "object" && !Array.isArray(input), "attrs")
  const others = Object.keys(input).filter(key => !Object.hasOwn(spec, key))
  for (const key of others) {
    const v = input[key]
    requireValid(keep && (v === null || typeof v === "string" || typeof v === "boolean" || Number.isFinite(v)), "attrs." + key)
  }
  const out: Record<string, Scalar> = {}
  for (const key of Object.keys(spec)) {
    const def = spec[key]
    requireValid(def, "attrs." + key)
    const v = Object.hasOwn(input, key) ? input[key] : def.default
    if (def.optional && (v === undefined || v === null)) continue
    requireValid(
      v !== undefined &&
        (v === null ? def.default === null : typeof v === def.kind) &&
        (typeof v !== "number" || Number.isFinite(v)) &&
        (!def.values || def.values.includes(v)),
      "attrs." + key,
    )
    out[key] = v
  }
  for (const key of others) out[key] = input[key]!
  return Object.freeze(out)
}
export function inline(n: Node) {
  return n.spec.group === "inline" || n.type === "text"
}
export function textblock(n: Node) {
  return /^(inline|text)[*+?]?$/.test(n.spec.content ?? "")
}
export function children(n: Node, from = 0, to = n.childCount) {
  if (n instanceof Tree && from >= 0 && to <= n.childCount) return n.children(from, to)
  const result: Node[] = []
  for (let i = from; i < to; i++) result.push(n.child(i))
  return result
}
function validate(spec: NodeSpec, root: ChunkTree | null) {
  let i = 0
  for (const part of spec.content?.split(" ") ?? []) {
    const op = part.slice(-1),
      name = "*+?".includes(op) ? part.slice(0, -1) : part
    const start = i
    const end = root?.matchEnd(i, name) ?? 0
    i = op === "*" || op === "+" ? end : Math.min(end, i + 1)
    requireValid(i > start || op === "*" || op === "?", spec.name + ".content[" + i + "] expected " + name)
  }
  requireValid(i === (root?.childCount ?? 0), spec.name + ".content[" + i + "]")
}

export function tree(n: Node): Tree {
  requireValid(n instanceof Tree, "foreign node")
  return n
}
export function range(n: Node, a: number, b: number) {
  requireValid(
    Number.isInteger(a) && Number.isInteger(b) && a >= 0 && a <= b && b <= n.contentSize,
    "invalid range",
  )
}
export function common(a: Position, b: Position) {
  let d = Math.min(a.depth, b.depth)
  while (d && a.start(d) !== b.start(d)) d--
  return d
}
export const empty: Slice = { content: [], openStart: 0, openEnd: 0 }
export class Tree implements Node {
  readonly owner: NativeSchema
  readonly type: string
  readonly spec: NodeSpec
  readonly attrs: Attrs
  readonly marks: readonly Mark[]
  readonly text: string | null
  readonly nodeSize: number
  readonly contentSize: number
  readonly childCount: number
  private readonly root: ChunkTree | null
  constructor(
    owner: NativeSchema,
    spec: NodeSpec,
    attrs: Attrs,
    marks: readonly Mark[],
    text: string | null,
    root: ChunkTree | null,
  ) {
    this.owner = owner
    this.type = spec.name
    this.spec = spec
    this.attrs = attrs
    this.marks = marks
    this.text = text
    this.root = root
    this.childCount = root?.childCount ?? 0
    this.contentSize = root?.contentSize ?? 0
    this.nodeSize = text !== null ? text.length : spec.content ? 2 + this.contentSize : 1
    Object.freeze<object>(this)
  }
  children(from: number, to: number) {
    const out: Node[] = []
    if (from < to) this.root?.append(out, from, to)
    return out
  }
  child(i: number): Node {
    requireValid(Number.isInteger(i) && i >= 0 && i < this.childCount, "child index")
    return this.root!.child(i)
  }
  offset(i: number) {
    return this.root?.offset(i) ?? 0
  }
  locate(pos: number) {
    return this.root?.locate(pos) ?? 0
  }
  withChild(i: number, n: Node): Tree {
    const old = this.child(i)
    if (old === n) return this
    requireValid(tree(n).owner === this.owner, "foreign schema")
    if (this.childCount > 1) checkWidth(this.type, old.childCount, n.childCount)
    if (inline(n) && this.spec.marks)
      requireValid(n.marks.every(m => this.spec.marks!.includes(m.type)), "marks")
    let root = this.root!
    if (n.text) {
      const left = i > 0 ? this.child(i - 1) : null
      const right = i + 1 < this.childCount ? this.child(i + 1) : null
      if (right?.text && sameMarks(right.marks, n.marks)) {
        n = this.owner.text(n.text + right.text, n.marks)
        root = root.withChild(i + 1, null)
      }
      if (left?.text && sameMarks(left.marks, n.marks)) {
        n = this.owner.text(left.text + n.text, n.marks)
        root = root.withChild(i, null)
        i--
      }
    }
    root = root.withChild(i, n)
    if (old.spec !== n.spec || root.childCount !== this.childCount) validate(this.spec, root)
    return new Tree(this.owner, this.spec, this.attrs, this.marks, null, root)
  }
  copy(list: readonly Node[]) {
    return this.owner.node(this.type, this.attrs, list, this.marks)
  }
  nodeAt(pos: number): Node | null {
    const p = this.resolve(pos),
      i = p.index(p.depth)
    return i < p.parent.childCount ? p.parent.child(i) : null
  }
  resolve(pos: number) {
    return new Path(this, pos)
  }
  nodesBetween(
    from: number,
    to: number,
    visit: (node: Node, pos: number, parent: Node, index: number) => boolean,
  ) {
    range(this, from, to)
    const walk = (n: Tree, start: number) => {
      let i = n.locate(Math.max(0, from - start))
      let p = start + n.offset(i)
      for (; i < n.childCount && p < to; i++) {
        const c = n.child(i)
        if (visit(c, p, n, i) && c.childCount) walk(tree(c), p + 1)
        p += c.nodeSize
      }
    }
    walk(this, 0)
  }
  textBetween(from: number, to: number, separator: string, leafText: (n: Node) => string) {
    const result: string[] = []
    let first = true
    this.nodesBetween(from, to, (n, p) => {
      const value =
        n.text !== null ? n.text.slice(Math.max(0, from - p), to - p) : n.spec.content ? "" : leafText(n)
      if (textblock(n) || (!inline(n) && value)) {
        if (!first) result.push(separator)
        first = false
      }
      result.push(value)
      return true
    })
    return result.join("")
  }
  slice(from: number, to: number, includeParents = false): Slice {
    range(this, from, to)
    if (from === to) return empty
    const a = this.resolve(from),
      b = this.resolve(to),
      d = includeParents ? 0 : common(a, b)
    function cut(n: Tree, start: number): NodeJSON[] {
      const out: NodeJSON[] = []
      let i = n.locate(Math.max(0, from - start)),
        p = start + n.offset(i)
      for (; i < n.childCount && p < to; i++) {
        const c = tree(n.child(i)),
          end = p + c.nodeSize
        if (from <= p && end <= to) out.push(c.toJSON())
        else if (c.text !== null) out.push(c.json([], c.text.slice(Math.max(0, from - p), to - p)))
        else out.push(c.json(cut(c, p + 1)))
        p = end
      }
      return out
    }
    return { content: cut(tree(a.node(d)), a.start(d)), openStart: a.depth - d, openEnd: b.depth - d }
  }
  eq(n: Node): boolean {
    if (n === this) return true
    if (
      n.type !== this.type ||
      n.text !== this.text ||
      n.childCount !== this.childCount ||
      !sameAttrs(n.attrs, this.attrs) ||
      !sameMarks(n.marks, this.marks)
    )
      return false
    for (let i = 0; i < this.childCount; i++) if (!this.child(i).eq(n.child(i))) return false
    return true
  }
  json(content: readonly NodeJSON[], text = this.text): NodeJSON {
    return {
      type: this.type,
      ...(Object.keys(this.attrs).length ? { attrs: this.attrs } : {}),
      ...(text !== null ? { text } : {}),
      ...(this.marks.length ? { marks: this.marks } : {}),
      ...(content.length ? { content } : {}),
    }
  }
  toJSON(): NodeJSON {
    return this.json(children(this).map(c => c.toJSON()))
  }
}
class Path implements Position {
  readonly pos: number
  readonly parent: Node
  readonly parentOffset: number
  readonly depth: number
  private readonly levels: { node: Tree; index: number; start: number }[] = []
  constructor(n: Tree, pos: number) {
    range(n, pos, pos)
    this.pos = pos
    let start = 0
    for (;;) {
      const i = n.locate(pos - start)
      this.levels.push({ node: n, index: i, start })
      const offset = start + n.offset(i)
      if (offset === pos || !n.child(i).spec.content) break
      n = tree(n.child(i))
      start = offset + 1
    }
    this.depth = this.levels.length - 1
    this.parent = n
    this.parentOffset = pos - start
  }
  private level(d: number) {
    const level = this.levels[d]
    requireValid(level, "depth")
    return level
  }
  node(d: number) { return this.level(d).node }
  index(d: number) { return this.level(d).index }
  start(d: number) { return this.level(d).start }
  before(d: number) {
    requireValid(d > 0, "root")
    return this.start(d) - 1
  }
  after(d: number) {
    return this.before(d) + this.node(d).nodeSize
  }
  marks(): readonly Mark[] {
    const i = this.index(this.depth),
      n = this.node(this.depth)
    if (!n.childCount) return []
    if (this.parentOffset > n.offset(i)) return n.child(i).marks
    const left = i ? n.child(i - 1) : null,
      right = i < n.childCount ? n.child(i) : null
    const other = left ? right : null
    return (left ?? right!).marks.filter(
      m =>
        n.owner.spec.marks.find(s => s.name === m.type)?.inclusive !== false ||
        other?.marks.some(x => sameMark(x, m)),
    )
  }
}
function keys(value: unknown, allowed: string[]) {
  requireValid(value && typeof value === "object" && !Array.isArray(value), "object expected")
  for (const k of Object.keys(value)) requireValid(allowed.includes(k), "unknown field " + k)
}
export class NativeSchema implements Schema {
  readonly spec: SchemaSpec
  private readonly keep: boolean
  constructor(spec: SchemaSpec) {
    this.spec = spec
    this.keep = spec.unknownAttrs === "keep"
    const names = new Set(spec.nodes.map(n => n.name))
    requireValid(names.size === spec.nodes.length && names.has("doc") && names.has("text"), "schema nodes")
    requireValid(new Set(spec.marks.map(m => m.name)).size === spec.marks.length, "schema marks")
    for (const n of spec.nodes) {
      for (const token of n.content?.split(" ") ?? []) {
        const name = token.replace(/[+*?]$/, "")
        requireValid(names.has(name) || name === "inline" || name === "block", "content " + token)
      }
      for (const name of n.marks ?? [])
        requireValid(
          spec.marks.some(m => m.name === name),
          "mark " + name,
        )
    }
  }
  mark(type: string, attrs?: Attrs): Mark {
    const spec = this.spec.marks.find(m => m.name === type)
    requireValid(spec, "unknown mark " + type)
    const values = attributes(spec.attrs, attrs, this.keep)
    return Object.freeze(Object.keys(values).length ? { type, attrs: values } : { type })
  }
  marks(list: readonly Mark[]): readonly Mark[] {
    requireValid(Array.isArray(list), "marks")
    const seen = new Set<string>()
    const result = list.map(m => {
      keys(m, ["type", "attrs"])
      requireValid(!seen.has(m.type), "duplicate mark")
      seen.add(m.type)
      return this.mark(m.type, m.attrs)
    })
    const rank = (m: Mark) => this.spec.marks.findIndex(s => s.name === m.type)
    return Object.freeze(result.sort((a, b) => rank(a) - rank(b)))
  }
  text(text: string, marks: readonly Mark[] = []) {
    requireValid(typeof text === "string" && text.length, "empty text")
    return new Tree(this, this.spec.nodes.find(n => n.name === "text")!, {}, this.marks(marks), text, null)
  }
  node(type: string, attrs?: Attrs, content: readonly Node[] = [], marks: readonly Mark[] = []): Tree {
    const spec = this.spec.nodes.find(n => n.name === type)
    requireValid(spec && type !== "text", "invalid node " + type)
    requireValid(!marks.length || spec.group === "inline", "block marks")
    const values = attributes(spec.attrs, attrs, this.keep)
    checkAttributes(type, values)
    const list: Node[] = []
    for (const c of content) {
      requireValid(tree(c).owner === this, "foreign schema")
      requireValid(!spec.marks || c.marks.every(m => spec.marks!.includes(m.type)), spec.name + ".marks")
      const first = list[0]
      if (first) checkWidth(type, first.childCount, c.childCount)
      const last = list.length ? list[list.length - 1] : undefined
      if (c.text && last?.text && sameMarks(last.marks, c.marks))
        list[list.length - 1] = this.text(last.text + c.text, c.marks)
      else list.push(c)
    }
    const root = list.length ? ChunkTree.build(list) : null
    validate(spec, root)
    if (type === "doc") requireValid(list.length, "empty doc")
    return new Tree(
      this,
      spec,
      values,
      this.marks(marks),
      null,
      root,
    )
  }
  doc(list: readonly Node[]): Doc {
    const root: Node = this.node("doc", {}, list)
    return root as Doc
  }
  check(doc: Doc) {
    requireValid(tree(doc).owner === this && doc.type === "doc", "invalid doc")
  }
  fromJSON(input: NodeJSON): Node {
    keys(input, input?.type === "text" ? ["type", "text", "marks"] : ["type", "attrs", "content", "marks"])
    if (input.type === "text") return this.text(input.text!, input.marks)
    requireValid(input.content === undefined || Array.isArray(input.content), "content")
    const list = (input.content ?? []).map((c, i) => {
      try {
        return this.fromJSON(c)
      } catch (e) {
        throw new RangeError("content[" + i + "]." + String(e))
      }
    })
    return this.node(input.type, input.attrs, list, input.marks)
  }
  parse(input: unknown): Doc {
    const doc = this.fromJSON(input as NodeJSON) as Doc
    this.check(doc)
    return doc
  }
}
export function schema(spec: SchemaSpec): Schema {
  return new NativeSchema(spec)
}
