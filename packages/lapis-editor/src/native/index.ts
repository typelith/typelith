import { Text, View } from "@lapisui/core"
import { createEditableSurface, editable, interactive, atomic, nodeId, leafId, type EditableSurfaceSession } from "@lapisui/core/edit-surface"
import { editorFor } from "../core/index.ts"
import { textblock } from "../core/model.ts"
import type { Platform } from "../core/surface.ts"
export type * from "../api/index.ts"

export const nativePlatform: Platform = {
  create: options => createEditableSurface(options),
  editable: host => editable(host as EditableSurfaceSession),
  atomic: () => atomic(),
  interactive: () => interactive(),
  identity: (_, element, atom) => (atom ? nodeId(element) : leafId(element)),
  // A line break is text of the paragraph: a box of its own would not break the line.
  element: (role, node, spec) => (role === "text" || (role === "atom" && node?.type === "hard_break") || (role === "block" && node && textblock(node)) ? Text(spec) : View(spec)),
}
export const editor = editorFor(nativePlatform)
export { composeExtensions } from "../core/index.ts"
export { defaultBlockType } from "../api/index.ts"
