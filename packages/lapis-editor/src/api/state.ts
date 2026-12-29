import type { Attrs, Doc, Mark, Node, Schema, Slice, Scalar } from "./model.ts"

/** `blocks`: whole blocks are selected, by position and in order; the rest is where the caret waits, in one of them. */
export type Selection =
  | { readonly type: "text", readonly anchor: number, readonly head: number, readonly blocks?: readonly number[] }
  | { readonly type: "node", readonly anchor: number, readonly blocks?: readonly number[] }
  | { readonly type: "all" }

interface Range {
  readonly from: number
  readonly to: number
}
interface Replace extends Range {
  readonly slice: Slice
  readonly structure: boolean
}
export type Step =
  | (Replace & { readonly type: "replace" })
  | (Replace & { readonly type: "replaceAround", readonly gapFrom: number, readonly gapTo: number, readonly insert: number })
  | (Range & { readonly type: "addMark" | "removeMark", readonly mark: Mark })
  | { readonly type: "attr", readonly pos: number, readonly name: string, readonly value: Scalar }

export interface Mapping {
  map(pos: number, assoc: -1 | 1): number
  deleted(pos: number, assoc: -1 | 1): boolean
  mapSelection(selection: Selection): Selection
}
export type Origin = "typing" | "composition" | "paste" | "command" | "remote" | "restore" | "proposal" | "undo" | "redo"
export interface Meta {
  readonly origin: Origin
  readonly time: number
  readonly closeHistory?: boolean
  readonly addToHistory?: boolean
}
export interface Snapshot {
  readonly doc: Doc
  readonly selection: Selection
  readonly storedMarks: readonly Mark[] | null
}
export interface State extends Snapshot {
  readonly now: () => number
  readonly commands: Commands
  readonly schema: Schema
  readonly revision: number
  readonly undoDepth: number
  readonly redoDepth: number
  /** Characters the undo and redo history keeps, for apps that hold on to many states. */
  readonly historySize: number
  tr(meta: Meta): Transaction
}
export interface Change extends Snapshot {
  readonly before: State
  readonly steps: readonly Step[]
  readonly mapping: Mapping
  readonly meta: Meta
}
export interface Transaction extends Change {
  step(step: Step): this
  replace(from: number, to: number, slice: Slice): this
  replaceSelection(slice: Slice): this
  insertText(text: string, from?: number, to?: number): this
  delete(from: number, to: number): this
  addMark(from: number, to: number, mark: Mark): this
  removeMark(from: number, to: number, mark: Mark): this
  setSelection(selection: Selection): this
  setStoredMarks(marks: readonly Mark[] | null): this
}
export type Dispatch = (transaction: Transaction) => boolean
export type Command = (state: State, dispatch?: Dispatch) => boolean
export interface Commands {
  toggleMark(mark: Mark): Command
  setBlockType(type: string, attrs?: Attrs): Command
  wrapIn(type: string, attrs?: Attrs): Command
  readonly lift: Command
  wrapInList(type: string, attrs?: Attrs): Command
  splitListItem(itemType: string): Command
  liftListItem(itemType: string): Command
  sinkListItem(itemType: string): Command
  insertNode(node: Node): Command
  setNodeAttr(pos: number, name: string, value: Scalar): Command
  readonly enter: Command
  readonly backspace: Command
  readonly deleteForward: Command
  readonly selectAll: Command
  readonly undo: Command
  readonly redo: Command
}
