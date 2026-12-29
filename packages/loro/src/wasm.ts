// Browser and Node use the upstream WebAssembly build of the same Loro release.
// Keep the TS surface and sync code shared with native.
import {
  LoroDoc, LoroList, LoroMap, LoroText, LoroTree, VersionVector,
  decodeFrontiers, encodeFrontiers, isContainer, type ContainerID, type TreeID
} from "loro-crdt"

function scalar(value: unknown): string | undefined {
  if (isContainer(value)) throw new TypeError("Expected scalar")
  return JSON.stringify(value)
}

function child(value: unknown): string {
  if (!isContainer(value)) throw new TypeError("Expected child container")
  return value.id
}

export class Document {
  private readonly doc = new LoroDoc()
  constructor() { this.doc.configDefaultTextStyle({expand: "after"}) }
  setPeerId(peer: number) { this.doc.setPeerId(peer) }
  commit(): boolean {
    const changed = this.doc.getPendingTxnLength() > 0
    this.doc.commit()
    return changed
  }
  version() { return this.doc.version().encode() }
  frontiers() { return encodeFrontiers(this.doc.frontiers()) }
  snapshot() { return this.doc.export({mode: "snapshot"}) }
  updates(bytes: Uint8Array) { return this.doc.export({mode: "update", from: VersionVector.decode(bytes)}) }
  ingest(bytes: Uint8Array) {
    const before = this.doc.oplogVersion()
    const status = this.doc.import(bytes)
    return Number(before.compare(this.doc.oplogVersion()) !== 0) | (status.pending?.size ? 2 : 0)
  }
  checkout(bytes: Uint8Array) { this.doc.checkout(decodeFrontiers(bytes)) }
  attach() { this.doc.checkoutToLatest() }
  restore(bytes: Uint8Array) { this.doc.revertTo(decodeFrontiers(bytes)) }
  styles(after: string[], none: string[]) {
    const styles: Record<string, {expand: "after" | "none"}> = {}
    for (const name of after) styles[name] = {expand: "after"}
    for (const name of none) styles[name] = {expand: "none"}
    this.doc.configTextStyle(styles)
  }

  textRoot(key: string) { return this.doc.getText(key).id }
  mapRoot(key: string) { return this.doc.getMap(key).id }
  listRoot(key: string) { return this.doc.getList(key).id }
  treeRoot(key: string) { return this.doc.getTree(key).id }
  private resolve(id: string) {
    const item = this.doc.getContainerById(id as ContainerID)
    if (!item || !("isDeleted" in item) || item.isDeleted()) throw new Error("Missing container")
    return item
  }
  private text(id: string) { return this.resolve(id) as LoroText }
  private map(id: string) { return this.resolve(id) as LoroMap }
  private list(id: string) { return this.resolve(id) as LoroList }
  private tree(id: string) { return this.resolve(id) as LoroTree }

  isText(id: string) { return this.resolve(id) instanceof LoroText }
  textLength(id: string) { return this.text(id).length }
  textContent(id: string) { return this.text(id).toString() }
  textDelta(id: string) { return JSON.stringify(this.text(id).toDelta()) }
  textInsert(id: string, pos: number, s: string) { this.text(id).insert(pos, s) }
  textDelete(id: string, pos: number, n: number) { this.text(id).delete(pos, n) }
  mark(id: string, start: number, end: number, name: string, v: string) {
    this.text(id).mark({start, end}, name, JSON.parse(v))
  }
  unmark(id: string, start: number, end: number, name: string) {
    this.text(id).unmark({start, end}, name)
  }

  mapKeys(id: string) { return this.map(id).keys() }
  mapGet(id: string, key: string) { return scalar(this.map(id).get(key)) }
  mapSet(id: string, key: string, v: string) { this.map(id).set(key, JSON.parse(v)) }
  mapDelete(id: string, key: string) { this.map(id).delete(key) }
  mapChild(id: string, key: string) { return child(this.map(id).get(key)) }
  ensureMap(id: string, key: string) { return this.map(id).ensureMergeableMap(key).id }
  ensureList(id: string, key: string) { return this.map(id).ensureMergeableList(key).id }
  listLength(id: string) { return this.list(id).length }
  listGet(id: string, pos: number) { return scalar(this.list(id).get(pos)) }
  listInsert(id: string, pos: number, v: string) { this.list(id).insert(pos, JSON.parse(v)) }
  listDelete(id: string, pos: number, n: number) { this.list(id).delete(pos, n) }
  listChild(id: string, pos: number) { return child(this.list(id).get(pos)) }
  insertMap(id: string, pos: number) { return this.list(id).insertContainer(pos, new LoroMap()).id }
  insertText(id: string, pos: number) { return this.list(id).insertContainer(pos, new LoroText()).id }

  treeCreate(id: string, parent: string) { return this.tree(id).createNode(parent ? parent as TreeID : undefined).id }
  treeMove(id: string, node: string, parent: string) {
    this.tree(id).move(node as TreeID, parent ? parent as TreeID : undefined)
  }
  treeDelete(id: string, node: string) { this.tree(id).delete(node as TreeID) }
  treeMeta(id: string, node: string) { return this.tree(id).getNodeByID(node as TreeID)!.data.id }
  treeValue(id: string) { return JSON.stringify(this.tree(id).toJSON()) }
}
