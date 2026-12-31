// The functions of @lapisui/core that have a macro of lith-macro.ts, and those that expansions call instead.
export const macroKeys = {
  "a11y": "@lapisui/core:src/a11y/attach.ts#a11y",
  "iconOf": "@lapisui/core:src/host/native/session.ts#iconOf",
  "styleOf": "@lapisui/core:src/host/native/session.ts#styleOf",
  "jsx": "@lapisui/core:src/jsx-runtime.ts#jsx",
  "keyframes": "@lapisui/core:src/motion/keyframes.ts#keyframes",
  "derive": "@lapisui/core:src/motion/values.ts#derive",
  "compositorFn": "@lapisui/core:src/motion/values.ts#compositorFn",
  "onMount": "@lapisui/core:src/runtime/runtime.ts#onMount",
  "signal": "@lapisui/core:src/signals/core.ts#signal",
  "effect": "@lapisui/core:src/signals/core.ts#effect",
  "tracked": "@lapisui/core:src/signals/tracked.ts#tracked",
  "cached": "@lapisui/core:src/signals/tracked.ts#cached",
  "batched": "@lapisui/core:src/signals/tracked.ts#batched",
  "cls": "@lapisui/core:src/styling/class.ts#cls",
  "variants": "@lapisui/core:src/styling/variants.ts#variants",
  "recipeFromJSON": "@lapisui/core:src/styling/variants.ts#recipeFromJSON",
  "createStyleSession": "@lapisui/compiler:src/style.ts#createStyleSession"
} as const;
