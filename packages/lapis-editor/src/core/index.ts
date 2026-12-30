import type { Child } from "@lapisui/core"
import { composer } from "../api/compose.ts"
import type { EditorAPI } from "../api/index.ts"
import { commands } from "./commands.ts"
import { schema } from "./model.ts"
import type { Platform } from "./surface.ts"
import { MountedEditorView } from "./view.ts"

// One kernel on every platform. Only the editable host differs.
export function editorFor(platform: Platform): EditorAPI<Child> {
  return {
    schema,
    commands,
    Editor(options, attached) {
      return new MountedEditorView(options, attached, platform).dom
    },
  }
}
export const composeExtensions = composer(schema)
