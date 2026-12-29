// The archive derives Document's declaration from lith-loro.
import { Document } from "#kernel"
import { ownBytes, type Bytes } from "@typelith/bindgen-runtime/bytes"

export type VersionVector = Uint8Array
export type Frontiers = Uint8Array
export type Change = "local" | "import" | "checkout"
export interface Delta { insert: string; attributes?: Record<string, unknown> }
export interface Range { start: number; end: number }
export type ExportOptions = { mode: "snapshot" } | { mode: "update"; from: VersionVector }

// the kernel panics on these
function rootName(key: string): string {
  if (key === "" || key.includes("/") || key.includes("\0")) throw new Error(`Loro: a root name is not empty and has no "/" or NUL: ${JSON.stringify(key)}`)
  return key
}

function index(n: number): number {
  if (!Number.isInteger(n) || n < 0 || n > 0xffffffff) throw new RangeError("Invalid offset")
  return n
}

function encode(value: unknown): string {
  const s = JSON.stringify(value)
  if (s === undefined) throw new TypeError("Expected JSON data")
  return s
}

function decode(s: string | undefined | null): unknown {
  return s == null ? undefined : JSON.parse(s)
}

class Container {
  protected readonly kernel: Document
  readonly id: string
  constructor(kernel: Document, id: string) {
    this.kernel = kernel
    this.id = id
  }
}

export class LoroText extends Container {
  get length(): number { return this.kernel.textLength(this.id) }
  toString(): string { return this.kernel.textContent(this.id) }
  toDelta(): Delta[] { return JSON.parse(this.kernel.textDelta(this.id)) as Delta[] }
  insert(pos: number, text: string): void { this.kernel.textInsert(this.id, index(pos), text) }
  delete(pos: number, length: number): void { this.kernel.textDelete(this.id, index(pos), index(length)) }
  mark(range: Range, name: string, value: unknown): void {
    this.kernel.mark(this.id, index(range.start), index(range.end), name, encode(value))
  }
  unmark(range: Range, name: string): void {
    this.kernel.unmark(this.id, index(range.start), index(range.end), name)
  }
}

export class LoroMap extends Container {
  keys(): string[] { return this.kernel.mapKeys(this.id) }
  get(key: string): unknown { return decode(this.kernel.mapGet(this.id, key)) }
  set(key: string, value: unknown): void { this.kernel.mapSet(this.id, key, encode(value)) }
  delete(key: string): void { this.kernel.mapDelete(this.id, key) }
  getMap(key: string): LoroMap { return new LoroMap(this.kernel, this.kernel.mapChild(this.id, key)) }
  getList(key: string): LoroList { return new LoroList(this.kernel, this.kernel.mapChild(this.id, key)) }
  ensureMap(key: string): LoroMap { return new LoroMap(this.kernel, this.kernel.ensureMap(this.id, key)) }
  ensureList(key: string): LoroList { return new LoroList(this.kernel, this.kernel.ensureList(this.id, key)) }
}

export class LoroList extends Container {
  get length(): number { return this.kernel.listLength(this.id) }
  get(pos: number): unknown { return decode(this.kernel.listGet(this.id, index(pos))) }
  insert(pos: number, value: unknown): void { this.kernel.listInsert(this.id, index(pos), encode(value)) }
  delete(pos: number, length: number): void { this.kernel.listDelete(this.id, index(pos), index(length)) }
  insertMap(pos: number): LoroMap { return new LoroMap(this.kernel, this.kernel.insertMap(this.id, index(pos))) }
  insertText(pos: number): LoroText { return new LoroText(this.kernel, this.kernel.insertText(this.id, index(pos))) }
  childId(pos: number): string { return this.kernel.listChild(this.id, index(pos)) }
  child(pos: number): LoroMap | LoroText {
    const id = this.childId(pos)
    return this.kernel.isText(id) ? new LoroText(this.kernel, id) : new LoroMap(this.kernel, id)
  }
}

export class LoroTree extends Container {
  create(parent = ""): string { return this.kernel.treeCreate(this.id, parent) }
  move(node: string, parent = ""): void { this.kernel.treeMove(this.id, node, parent) }
  delete(node: string): void { this.kernel.treeDelete(this.id, node) }
  meta(node: string): LoroMap { return new LoroMap(this.kernel, this.kernel.treeMeta(this.id, node)) }
  toJSON(): unknown { return JSON.parse(this.kernel.treeValue(this.id)) }
}

export class LoroDoc {
  private readonly kernel = new Document()
  private readonly listeners = new Set<(change: Change) => void>()
  private readonly beforeChange = new Set<() => void>()
  private detached = false

  /** Finish outstanding editor input before changing the underlying version. */
  beforeVersionChange(listener: () => void): () => void {
    this.beforeChange.add(listener)
    return () => { this.beforeChange.delete(listener) }
  }
  private prepare(): void {
    for (const listener of Array.from(this.beforeChange)) listener()
  }

  /** Omit for a random peer. An assigned ID must be unique across writers. */
  constructor(peer?: number) {
    if (peer !== undefined) this.kernel.setPeerId(index(peer))
  }

  get readOnly(): boolean { return this.detached }
  getText(key: string): LoroText { return new LoroText(this.kernel, this.kernel.textRoot(rootName(key))) }
  getMap(key: string): LoroMap { return new LoroMap(this.kernel, this.kernel.mapRoot(rootName(key))) }
  getList(key: string): LoroList { return new LoroList(this.kernel, this.kernel.listRoot(rootName(key))) }
  getTree(key: string): LoroTree { return new LoroTree(this.kernel, this.kernel.treeRoot(rootName(key))) }
  configTextStyle(after: string[], none: string[]): void { this.kernel.styles(after, none) }
  subscribe(listener: (change: Change) => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }
  private notify(change: Change): void {
    for (const listener of Array.from(this.listeners)) listener(change)
  }
  commit(): void {
    if (this.kernel.commit()) this.notify("local")
  }
  version(): Bytes { this.commit(); return ownBytes(this.kernel.version()) }
  frontiers(): Bytes { this.commit(); return ownBytes(this.kernel.frontiers()) }
  export(options: ExportOptions): Bytes {
    this.commit()
    return ownBytes(options.mode === "snapshot" ? this.kernel.snapshot() : this.kernel.updates(options.from))
  }
  /** `pending`: some of `bytes` builds on updates this document does not have; it applies once they are imported. */
  import(bytes: Uint8Array): { pending: boolean } {
    this.prepare()
    if (this.detached) throw new Error("Read-only checkout")
    this.commit()
    const status = this.kernel.ingest(bytes)
    if (status & 1) this.notify("import")
    return { pending: (status & 2) !== 0 }
  }
  checkout(at: Frontiers): void {
    this.prepare()
    this.commit()
    this.kernel.checkout(at)
    this.detached = true
    this.notify("checkout")
  }
  attach(): void {
    this.prepare()
    this.kernel.attach()
    this.detached = false
    this.notify("checkout")
  }
  revertTo(at: Frontiers): void {
    this.prepare()
    if (this.detached) throw new Error("Read-only checkout")
    this.commit()
    this.kernel.restore(at)
    this.kernel.commit()
    this.notify("local")
  }
}
