// The macros behind functions of this package (packages/lapis-compiler/src/lith-macro.ts), in a native build.
export { atCaller } from "lith:macro";
export { a11y, batched, cached, cls, compositorFn, derive, effect, iconOf, jsx, keyframes, onMount, signal, styleOf, tracked, variants } from "@lapisui/compiler/lith-macro" with { type: "macro" };
