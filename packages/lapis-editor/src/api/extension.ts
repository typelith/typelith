import type { NodeSpec, MarkSpec, Node, Mark, Schema } from "./model.ts"
import type { Command } from "./state.ts"
import type { EditorView, NodeViewFactory, Plugin } from "./view.ts"

export interface SlashItem {
  readonly id: string
  readonly label: string
  readonly keywords?: readonly string[]
  readonly execute: (view: EditorView, range: { from: number; to: number }) => boolean
}
export interface InputRule {
  readonly match: RegExp
  readonly run: (view: EditorView, match: RegExpExecArray, from: number, to: number) => boolean
}
export interface Extension<Child> {
  readonly name: string
  readonly priority?: number
  readonly nodes?: readonly NodeSpec[]
  readonly marks?: readonly MarkSpec[]
  readonly nodeViews?: Readonly<Record<string, NodeViewFactory<Child>>>
  readonly nodeClass?: (node: Node) => string | undefined
  readonly markClass?: (mark: Mark) => string | undefined
  readonly keymap?: Readonly<Record<string, Command>>
  readonly inputRules?: readonly InputRule[]
  readonly slashItems?: readonly SlashItem[]
  readonly plugin?: Plugin<Child>
}
export interface ExtensionBundle<Child> {
  readonly schema: Schema
  readonly nodeViews: Readonly<Record<string, NodeViewFactory<Child>>>
  readonly nodeClass: (node: Node) => string
  readonly markClass: (mark: Mark) => string
  readonly slashItems: readonly SlashItem[]
  readonly plugin: Plugin<Child>
  readonly plugins: readonly Plugin<Child>[]
}
