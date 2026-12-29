import { editorFor } from "../core/index.ts"
import { webPlatform } from "./surface.ts"
export type * from "../api/index.ts"

// The browser runs the same kernel as native, over a DOM EditableSurface.
export const editor = editorFor(webPlatform)
export { composeExtensions } from "../core/index.ts"
export { defaultBlockType } from "../api/structure.ts"
