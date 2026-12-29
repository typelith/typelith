// Pure inputs shared by the Web transform, native macros and runtime.
export { compileRecipe, resolveRecipe, resolveRecipes, type Recipe, type CompiledRecipe } from "./styling/recipe.js";
export { semanticColors, radiusSlots, shadowSlots } from "./styling/palette.js";
export { WEB_SHADOW } from "./styling/shadow-web.js";
export { BindingSpec, A11Y_KEYS, COMMON_ATTRS, ELEMENT_ATTRS, ELEMENT_KINDS, ELEMENT_NAMES, EVENT_PROPS, FIXED_ATTR_NAMES, MOVED_ATTRS } from "./dom/command-ids.js";
export { ProgramBuilder, TooLarge, VM } from "./motion/program.js";
export { parseColor } from "./styling/color.js";
export { calcTerms, parseEasing, parseFlex, parseIterations, parseScalar, parseTime, parseTransformFunctions, parseTransitionProperty, transformName, type Scalar } from "./styling/style-value.js";
