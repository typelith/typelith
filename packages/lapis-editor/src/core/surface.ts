import type { Attachment, Child, ClassValue, RenderTarget } from "@lapisui/core"
import type { Intent as HostIntent, Point, SurfaceBatch as HostBatch, SurfaceOptions, SurfaceRect, SurfaceSelection, TransferItem } from "@lapisui/core/edit-surface"
import type { Node, NodeStyle, Transfer } from "../api/index.ts"
export type { Point, SurfaceSelection, TransferItem, SurfaceOptions } from "@lapisui/core/edit-surface"

// A DOM host can name the drop point and a move, and read files. The native
// host moves the surface selection to the drop point before it reports one.
export type Intent = HostIntent & { readonly at?: Point; readonly move?: boolean; readonly files?: Transfer["files"] | Promise<Transfer["files"]> }
export type SurfaceBatch = Omit<HostBatch, "intents"> & { intents: Intent[] }

// The one editable host contract of the kernel. @lapisui/core/edit-surface sessions
// satisfy it on every native platform; web/surface.ts maps it onto the DOM.
export interface EditorHost {
  listen(receive: (batch: SurfaceBatch) => boolean | void): () => void
  commit(baseRev: number): boolean
  setSelection(baseRev: number, selection: SurfaceSelection): boolean
  scrollIntoView(point: Point): void
  focus(): void
  hasFocus(): boolean
  readonly composition: { commit(): void }
  caretRect(point: Point): SurfaceRect | null
  leafRects(leaf: number, from: number, to: number): SurfaceRect[]
  hitTest(x: number, y: number): Point | number | null
  origin(): number[]
  flush(): void
  bindKey(key: string, mods: number, local: boolean): void
  setHistory(canUndo: boolean, canRedo: boolean): void
  pairsEnabled(enabled: boolean): void
  // Hide the caret and the text highlight while the editor shows its own selection.
  selectionVisible(visible: boolean): void
  // Every format of a copy. A host without rich clipboard keeps only the text.
  writeText(text: string, items?: TransferItem[]): boolean | Promise<boolean>
  readText(): string
  transfer(kind: "paste" | "drop", items: TransferItem[]): void
}

export interface ElementSpec {
  readonly ref?: (element: RenderTarget) => void
  readonly use?: Attachment
  readonly class?: ClassValue
  readonly style?: NodeStyle
  readonly children: Child
}
// Text leaves, atoms and blocks. Native draws Lapis Text / View; the DOM
// host may give them semantic elements. node is null for an empty leaf or widget.
export type Role = "text" | "atom" | "block"

export interface Platform {
  create(options: SurfaceOptions): EditorHost
  editable(host: EditorHost): Attachment
  atomic(host: EditorHost): Attachment
  interactive(host: EditorHost): Attachment
  identity(host: EditorHost, element: RenderTarget, atom: boolean): number
  element(role: Role, node: Node | null, spec: ElementSpec): Child
}

// The per-view attachments and leaf identity, bound to one host.
export interface EditorSurfaceBindings {
  editable: Attachment
  atomic: Attachment
  interactive: Attachment
  identity(element: RenderTarget, atom: boolean): number
}
