// Port of github.com/loro-dev/loro-prosemirror v0.4.4, 0e036a9bedb432ea7ae238c82d379e1a2fca11d6 (MIT, see LICENSE).
import type { Doc, Node, NodeJSON, Scalar, Schema } from "@lapisui/editor"
import { LoroDoc, LoroMap, LoroText, type LoroList } from "../index.js"
import { equal, textBlock, marksOf, readMarks, writeText } from "./text.js"

type Child = Node | Node[]

function groups(node: Node): Child[] {
  const result: Child[] = []
  for (let i = 0; i < node.childCount; i++) {
    const child = node.child(i)
    const last = result[result.length - 1]
    if (child.text === null) result.push(child)
    else if (Array.isArray(last)) last.push(child)
    else result.push([child])
  }
  // Give peers editing an empty paragraph the same text identity.
  if (textBlock(node) && !result.length) result.push([])
  return result
}

function same(a: Child, b: Child): boolean {
  if (a === b) return true
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((n, i) => n.eq(b[i]!))
  return !Array.isArray(b) && a.eq(b)
}

/**
 * Peers that each delete some of a list's items leave a list without any, which no document may hold. It stays in the CRDT, where
 * a peer may still be adding to it, and is passed over: by reading, and by every write that goes to a child by its index.
 */
function hollow(map: LoroMap, schema: Schema): boolean {
  const type = map.get("nodeName")
  const rule = schema.spec.nodes.find(n => n.name === type)?.content
  // A content rule with a term that is neither `*` nor `?` cannot be empty.
  if (!rule || !rule.split(" ").some(term => !/[*?]$/.test(term))) return false
  const list = map.getList("children"), length = list.length
  for (let i = 0; i < length; i++) {
    const child = list.child(i)
    if (!(child instanceof LoroMap && hollow(child, schema))) return false
  }
  return true
}

function holed(map: LoroMap, schema: Schema): boolean {
  // A document that nothing was written to yet has no list to ask for.
  if (map.get("nodeName") === undefined) return false
  const list = map.getList("children"), length = list.length
  for (let i = 0; i < length; i++) {
    const child = list.child(i)
    if (child instanceof LoroMap && (hollow(child, schema) || holed(child, schema))) return true
  }
  return false
}

/**
 * Where in `list` the children of the node that was read are: child `i` is at `at[i]`. Null when nothing in the document is passed
 * over, so that the two are the same. Only a change from outside can leave such a thing: it is looked for when one arrives, not
 * by the writes, which go to one path only.
 */
export function placesIn(doc: LoroDoc, list: LoroList, schema: Schema): number[] | null {
  return lookFor(doc, schema).gaps ? seen(list, schema) : null
}

/** Reads only: a write asks this in its middle. */
function seen(list: LoroList, schema: Schema): number[] {
  const at: number[] = [], length = list.length
  for (let i = 0; i < length; i++) {
    const child = list.child(i)
    if (!(child instanceof LoroMap && hollow(child, schema))) at.push(i)
  }
  return at
}

function readNode(map: LoroMap, schema: Schema): NodeJSON {
  const type = map.get("nodeName")
  if (typeof type !== "string") throw new Error("Missing nodeName")
  const attrs = map.getMap("attributes")
  const values: Record<string, Scalar> = {}
  for (const key of attrs.keys()) values[key] = attrs.get(key) as Scalar
  const list = map.getList("children")
  const content: NodeJSON[] = []
  const length = list.length
  for (let i = 0; i < length; i++) {
    const child = list.child(i)
    if (child instanceof LoroText) {
      for (const run of child.toDelta()) {
        const marks = readMarks(run.attributes ?? {})
        content.push(marks.length ? {type: "text", text: run.insert, marks} : {type: "text", text: run.insert})
      }
    } else if (!hollow(child, schema)) content.push(readNode(child, schema))
  }
  const marks = map.get("marks") as Record<string, unknown> | undefined
  return {type, ...(Object.keys(values).length ? {attrs: values} : {}),
    ...(content.length ? {content} : {}), ...(marks !== undefined ? {marks: readMarks(marks)} : {})}
}

type Places = (list: LoroList) => number[] | null

function lookFor(doc: LoroDoc, schema: Schema): Positions {
  const current = positions(doc)
  if (current.schema !== schema) {
    current.schema = schema
    current.gaps = holed(doc.getMap("doc"), schema)
  }
  return current
}

function writeNode(map: LoroMap, node: Node, places: Places, previous?: Node, slots?: Slots): void {
  if (previous === node) return
  if (!previous || node.type !== previous.type) map.set("nodeName", node.type)
  const attrs = previous ? map.getMap("attributes") : map.ensureMap("attributes")
  if (!previous || previous.attrs !== node.attrs) {
    for (const key of attrs.keys()) if (!Object.hasOwn(node.attrs, key)) attrs.delete(key)
    for (const key of Object.keys(node.attrs)) {
      const v = node.attrs[key]
      if (!equal(attrs.get(key), v)) attrs.set(key, v)
    }
  }
  if (node.marks.length || previous?.marks.length) {
    const marks = marksOf(node)
    if (!equal(map.get("marks"), marks)) map.set("marks", marks)
  }
  const list = previous ? map.getList("children") : map.ensureList("children")
  const before = previous ? groups(previous) : []
  const after = groups(node)
  // Imported documents may have no text in an empty block, or adjacent
  // text containers from concurrent inserts. Align only this changed block.
  let at = previous ? places(list) : null
  if ((at?.length ?? list.length) !== before.length) {
    if (list.length) list.delete(0, list.length)
    before.length = 0
    at = null
  }
  const place = (i: number) => (at ? at[i]! : i)
  let left = 0, a = before.length, b = after.length
  while (left < a && left < b && same(before[left]!, after[left]!)) left++
  while (left < a && left < b && same(before[a - 1]!, after[b - 1]!)) { a--; b-- }
  if (slots) {
    if (a !== b) slots.length = Math.min(left, slots.length) // the suffix moves too
    else slots.fill(undefined, left, a)
  }
  // Keep the unchanged prefix and suffix attached. Reuse containers inside
  // the change when their node kinds still agree, preserving CRDT identity.
  while (left < a && left < b) {
    const old = before[left]!, next = after[left]!
    const child = list.child(place(left))
    if (Array.isArray(next) && Array.isArray(old) && child instanceof LoroText) {
      writeText(child, next)
    } else if (!Array.isArray(next) && !Array.isArray(old) && child instanceof LoroMap) {
      writeNode(child, next, places, old)
    } else break
    left++
  }
  // Before whatever is deleted here, or before the first child that stays. One at a time: what is passed over lies between.
  const start = left < before.length ? place(left) : list.length
  for (let i = a - 1; i >= left; i--) list.delete(place(i), 1)
  for (let i = left; i < b; i++) {
    const child = after[i]!, to = start + i - left
    if (Array.isArray(child)) writeText(list.insertText(to), child)
    else writeNode(list.insertMap(to), child, places)
  }
}

export function configure(doc: LoroDoc, schema: Schema): void {
  const after: string[] = [], none: string[] = []
  for (const mark of schema.spec.marks) {
    if (mark.inclusive === false) none.push(mark.name)
    else after.push(mark.name)
  }
  doc.configTextStyle(after, none)
  // Listens before the view does, so that what a change from outside left behind is known before anything writes.
  lookFor(doc, schema)
}

export function readEditor(doc: LoroDoc, schema: Schema): Doc | null {
  const root = doc.getMap("doc")
  if (!root.keys().length) return null
  if (root.get("schemaVersion") !== 1) throw new Error("doc.schemaVersion: expected 1")
  const read = readNode(root, schema)
  return schema.parse(read.content ? read : {...read, content: [{type: "paragraph"}]})
}

export function writeEditor(doc: LoroDoc, node: Doc, schema: Schema): void {
  schema.check(node)
  configure(doc, schema)
  sync(doc, node, schema, readEditor(doc, schema) ?? undefined)
}

export function sync(doc: LoroDoc, node: Doc, schema: Schema, previous?: Doc): void {
  if (doc.readOnly) throw new Error("Cannot edit a checkout")
  // Asked before the first write: asking commits, and one edit is one commit, or a peer reads half of it.
  const { gaps } = lookFor(doc, schema)
  commitEditor(doc, slots => {
    const root = doc.getMap("doc")
    if (!previous) root.set("schemaVersion", 1)
    writeNode(root, node, list => (gaps ? seen(list, schema) : null), previous, slots)
  })
}

// Each key represents one unchanged position in one document. Editor writes invalidate
// the positions they touch. Imports, checkouts and other writers invalidate all of them.
type Slots = (object | undefined)[]
type Positions = { slots: Slots; writing: boolean; schema?: Schema; gaps?: boolean }
const cached = new WeakMap<LoroDoc, Positions>()
export type Known = WeakMap<object, Node>

function positions(doc: LoroDoc): Positions {
  doc.commit()
  const prior = cached.get(doc)
  if (prior) return prior
  const current: Positions = {slots: [], writing: false}
  cached.set(doc, current)
  doc.subscribe(change => {
    if (!current.writing || change !== "local") {
      current.slots.length = 0
      if (current.schema) current.gaps = holed(doc.getMap("doc"), current.schema)
    }
    current.writing = false
  })
  return current
}

export function commitEditor(doc: LoroDoc, write: (slots: Slots | undefined) => void): void {
  const current = cached.get(doc)
  // Keep pending external writes out of the editor's own commit.
  if (current) doc.commit()
  write(current?.slots)
  if (!current) return doc.commit()
  current.writing = true
  try { doc.commit() } finally { current.writing = false }
}

/** Notes the blocks of a document that was just read from `doc`. */
export function remember(doc: LoroDoc, node: Doc, known: Known): void {
  const { slots } = positions(doc)
  for (let i = 0; i < node.childCount; i++) known.set(slots[i] ??= {}, node.child(i))
}

/** Whether the CRDT holds block `i` of `node`. Reads it, whatever is known. */
export function holdsBlock(doc: LoroDoc, node: Doc, i: number, schema: Schema): boolean {
  const list = doc.getMap("doc").getList("children"), at = placesIn(doc, list, schema)
  if ((at?.length ?? list.length) !== node.childCount) return false
  const child = list.child(at ? at[i]! : i)
  if (child instanceof LoroText) return false
  try { return schema.parse({type: node.type, content: [readNode(child, schema)]}).child(0).eq(node.child(i)) }
  catch { return false }
}

/** Makes the CRDT hold `node` again when it holds something else. Writes the differences. */
export function rewriteEditor(doc: LoroDoc, node: Doc, schema: Schema): void {
  let held: Doc | null = null
  try { held = readEditor(doc, schema) } catch { /* Not a document any more: all of it is written. */ }
  sync(doc, node, schema, held ?? undefined)
}

/** Whether the CRDT holds exactly `node`, in this order. Reads only the top-level blocks that `known` does not have in their
 * containers, and adds the equal ones, so a save after an edit costs that edit. */
export function holds(doc: LoroDoc, node: Doc, schema: Schema, known?: Known): boolean {
  const slots = known ? positions(doc).slots : undefined
  const list = doc.getMap("doc").getList("children"), places = placesIn(doc, list, schema)
  if ((places?.length ?? list.length) !== node.childCount) return false
  const at: number[] = [], content: NodeJSON[] = []
  for (let i = 0; i < node.childCount; i++) {
    const slot = slots?.[i]
    if (slot && known?.get(slot) === node.child(i)) continue
    const child = list.child(places ? places[i]! : i)
    if (child instanceof LoroText) return false
    at.push(i)
    content.push(readNode(child, schema))
  }
  if (!at.length) return true
  const read = schema.parse({type: node.type, content})
  if (!at.every((i, k) => read.child(k).eq(node.child(i)))) return false
  if (known && slots) for (const i of at) known.set(slots[i] ??= {}, node.child(i))
  return true
}
