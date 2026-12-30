import type { Child } from "@lapisui/core"
import type { EditorAPI } from "../api/index.ts"
export type * from "../api/index.ts"
export declare const editor: EditorAPI<Child>
export declare const composeExtensions: ReturnType<typeof import("../api/compose.ts").composer>
export { defaultBlockType } from "../api/index.ts"
