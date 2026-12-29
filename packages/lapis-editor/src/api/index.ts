import type { Schema, SchemaSpec } from "./model.ts"
import type { Commands } from "./state.ts"
import type { EditorOptions, EditorView } from "./view.ts"

export type * from "./model.ts"
export type * from "./state.ts"
export type * from "./view.ts"

export interface EditorAPI<Child> {
  schema(spec: SchemaSpec): Schema
  readonly commands: Commands
  Editor(options: EditorOptions<Child>, attached: (view: EditorView | null) => void): Child
}

export type * from "./extension.ts"
export { defaultBlockType } from "./structure.ts"
