export type Scalar = string | number | boolean | null
export type Attrs = Readonly<Record<string, Scalar>>
export interface Mark {
  readonly type: string
  readonly attrs?: Attrs
}
export function sameAttrs(a: Attrs = {}, b: Attrs = {}) {
  if (a === b) return true
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every(k => Object.hasOwn(b, k) && a[k] === b[k])
}
/** Nodes and marks compare by type and attributes, including schema defaults on parsed nodes. */
export function sameType(a: Pick<NodeJSON, "type" | "attrs">, b: Pick<NodeJSON, "type" | "attrs">) {
  return a.type === b.type && sameAttrs(a.attrs, b.attrs)
}
export interface NodeJSON {
  readonly type: string
  readonly attrs?: Attrs
  readonly text?: string
  readonly marks?: readonly Mark[]
  readonly content?: readonly NodeJSON[]
}
export interface DocJSON extends NodeJSON {
  readonly type: "doc"
  readonly content: readonly NodeJSON[]
}

export interface Attribute {
  readonly kind: "string" | "number" | "boolean"
  readonly default?: Scalar
  readonly values?: readonly Scalar[]
  /** A node without a value for it (or with null) does not have the attribute at all: not in `attrs`, nor in what is saved. */
  readonly optional?: boolean
  /** Goes on to the block that a split, or a change of kind, makes of this one, if that kind has it, too: a colour, not a level. */
  readonly carry?: boolean
}
export interface MarkSpec {
  readonly name: string
  readonly attrs?: Readonly<Record<string, Attribute>>
  readonly inclusive?: boolean
  readonly code?: boolean
}
export interface NodeSpec {
  readonly name: string
  readonly attrs?: Readonly<Record<string, Attribute>>
  readonly group?: "block" | "inline"
  readonly content?: string
  readonly marks?: readonly string[]
  readonly atom?: boolean
  readonly code?: boolean
  readonly isolating?: boolean
  readonly defining?: boolean
}
export interface SchemaSpec {
  readonly nodes: readonly NodeSpec[]
  readonly marks: readonly MarkSpec[]
  /** What to do with an attribute that the schema does not name, as in a document from a newer version of the program. It is
   * an error unless this is "keep": then its value (a string, number, boolean or null) stays on the node or mark through
   * edits, and changing the kind of a block drops it as it drops the others. An unknown node or mark is always an error. */
  readonly unknownAttrs?: "keep"
}
export interface Schema {
  readonly spec: SchemaSpec
  doc(children: readonly Node[]): Doc
  node(type: string, attrs?: Attrs, children?: readonly Node[], marks?: readonly Mark[]): Node
  text(text: string, marks?: readonly Mark[]): Node
  mark(type: string, attrs?: Attrs): Mark
  parse(input: unknown): Doc
  fromJSON(input: NodeJSON): Node
  check(doc: Doc): void
}
export interface Slice {
  readonly content: readonly NodeJSON[]
  readonly openStart: number
  readonly openEnd: number
}
export interface Position {
  readonly pos: number
  readonly depth: number
  readonly parent: Node
  readonly parentOffset: number
  node(depth: number): Node
  index(depth: number): number
  start(depth: number): number
  before(depth: number): number
  after(depth: number): number
  marks(): readonly Mark[]
}
export interface Node {
  readonly type: string
  readonly spec: NodeSpec
  readonly attrs: Attrs
  readonly marks: readonly Mark[]
  readonly text: string | null
  readonly nodeSize: number
  readonly contentSize: number
  readonly childCount: number
  child(index: number): Node
  nodeAt(pos: number): Node | null
  resolve(pos: number): Position
  nodesBetween(from: number, to: number, visit: (node: Node, pos: number, parent: Node, index: number) => boolean): void
  textBetween(from: number, to: number, separator: string, leafText: (node: Node) => string): string
  slice(from: number, to: number, includeParents?: boolean): Slice
  eq(other: Node): boolean
  toJSON(): NodeJSON
}
export interface Doc extends Node {
  readonly type: "doc"
  toJSON(): DocJSON
}
