import type { Doc, Mark, Node, Schema, Slice } from "./model.ts"
import type { Attachment } from "@lapisui/core"
import type { Change, Command, Dispatch, State, Selection } from "./state.ts"

export interface Transfer {
  readonly text: string
  readonly markdown?: string
  /** For other programs; a copy of an editor also carries its slice here (`withSlice`). */
  readonly html?: string
  readonly slice?: Slice
  readonly files: readonly { readonly name: string, readonly mime: string, readonly bytes: Uint8Array }[]
}
/** A synchronous writer can return void for success. A cut waits for confirmation before deleting. */
export type Write = (data: Transfer) => void | boolean | Promise<boolean>
export type Input =
  | { readonly type: "key", readonly key: string, readonly code: string, readonly modifiers: readonly string[] }
  | { readonly type: "text", readonly from: number, readonly to: number, readonly text: string, readonly committedIME: boolean }
  | { readonly type: "paste" | "drop", readonly data: Transfer, readonly at: number,
      /** Paste as plain text: only `data.text` counts. */
      readonly plain?: boolean }
  | { readonly type: "copy" | "cut", readonly write: Write }

/** What an app does with copies and pastes. Without it an editor keeps formatting to itself and shares plain text. */
export interface Clipboard {
  /** Adds the formats other programs read. */
  describe(data: Transfer): Transfer
  /** Offers a copy to the system. `plain` offers text alone, where nothing richer works. The DOM does this by itself. `cut`: what is copied goes away then. */
  write?(data: Transfer, plain: (text: string) => boolean | Promise<boolean>, cut: boolean): ReturnType<Write>
  /** What the clipboard holds now. Calls `done` once, at once or later; null when there is nothing to paste and the user knows. */
  read?(plain: () => string, done: (data: Transfer | null) => void): void
  /** What a paste or drop event brought along, made fit for this editor; null when the user knows why nothing comes of it. */
  receive?(data: Transfer, drop: boolean): Transfer | null
  /** A paste that `read` answered had no place where the caret was: the user should learn why nothing changed. */
  refused?(): void
}

export type GetPos = () => number | undefined
export type Decoration<Child> =
  | { readonly type: "inline" | "node", readonly from: number, readonly to: number, readonly className: string }
  | { readonly type: "widget", readonly pos: number, readonly key: string, readonly side: -1 | 1,
      readonly render: (view: EditorView, getPos: GetPos) => Child, readonly destroy?: () => void }
export interface NodeView<Child> {
  readonly interactive?: boolean
  readonly stopEvent?: (event: unknown) => boolean
  readonly root: Child
  update?(node: Node, decorations: readonly Decoration<Child>[]): boolean
  select?(selected: boolean): void
  destroy?(): void
}
export type NodeViewFactory<Child> = (node: Node, view: EditorView, getPos: GetPos,
  content: Child | null, decorations: readonly Decoration<Child>[]) => NodeView<Child>

export interface Plugin<Child> {
  readonly key: string
  init?(state: State): void
  handleInput?(view: EditorView, input: Input): boolean
  composition?(view: EditorView, active: boolean): void
  filterTransaction?(change: Change): boolean
  applied?(change: Change, state: State): void
  decorations?(state: State): readonly Decoration<Child>[]
  destroy?(): void
}
/** Sizes a schema can store on a node. */
export interface NodeStyle {
  readonly width?: number
}
export interface EditorOptions<Child> {
  readonly schema: Schema
  readonly doc: Doc
  readonly selection?: Selection
  /** The last state of an earlier view of the same document: its selection and undo history go on. */
  readonly resume?: State
  readonly clipboard?: Clipboard
  readonly readOnly?: boolean
  /** A hint is shown where the text of the empty line with the caret begins. Native draws the caret beside it, in the margin, as in an empty
   *  <Input> with a placeholder. A browser draws its own caret: no effect there. Read reactively. */
  readonly hintShown?: () => boolean
  readonly plugins?: readonly Plugin<Child>[]
  readonly nodeViews?: Readonly<Record<string, NodeViewFactory<Child>>>
  readonly nodeClass?: (node: Node) => string
  readonly nodeStyle?: (node: Node) => NodeStyle | undefined
  readonly markClass?: (mark: Mark) => string
  /** What stands for a block that cannot be drawn. Its content stays in the document. */
  readonly brokenBlock?: (node: Node) => Child
  /** Hears of a block (its type) that could not be drawn and of plugins that failed; without it the console does. */
  readonly onError?: (error: unknown, type?: string) => void
  readonly pairs?: readonly { readonly left: string, readonly right: string }[]
  /** The height of the page at most, for an app that will report the page with `setViewport`: until it does, one page around the
   * selection is rendered. Without it all of the document is. */
  readonly viewport?: number
  readonly now: () => number
}
export interface Rect {
  readonly left: number
  readonly right: number
  readonly top: number
  readonly bottom: number
}
export interface EditorView {
  readonly state: State
  readonly composing: boolean
  readonly dispatch: Dispatch
  /** Process input already supplied by the application, including a paste without a clipboard read. */
  handle(input: Input): boolean
  run(command: Command): boolean
  finishComposition(): boolean
  focus(): void
  hasFocus(): boolean
  coordsAtPos(pos: number): Rect
  posAtCoords(x: number, y: number): number | null
  /** Box of a rendered node, or null when it is outside the rendered window. */
  nodeRect(pos: number): Rect | null
  /** Document range that currently has elements. */
  readonly rendered: { readonly from: number, readonly to: number }
  /** For a control inside a node view that is not `interactive` as a whole: presses and keys in it are its own. */
  readonly control: Attachment
  /** Hide the caret and text highlight while an app draws a selection of its own. */
  selectionVisible(visible: boolean): void
  setViewport(scrollTop: number, viewportHeight: number): void
  bindKey(key: string, mods: number, local: boolean): void
  /**
   * The same as pressing Ctrl/⌘ and this key, for a menu that offers it. Returns whether it was handled; "v" is not when there is no
   * text to paste or the page may not read the clipboard, and the app should say so.
   */
  press(key: string, shift?: boolean): boolean
  scrollIntoView(): void
  refresh(): void
  destroy(): void
}
