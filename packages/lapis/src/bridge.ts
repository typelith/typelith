// '@lapisui/core/bridge', the internal entry of the low-level element APIs @lapisui/primitives and @lapisui/kit build on. Not for apps
// (tools/gates/boundaries.mjs): an app writes elements, attachments and Window instead.
export * from './interaction/interaction.js';
export { describe } from './a11y/attach.js';
export { boundToWindow, inWindow } from './window/window.js';
export { expression, childText, isElementMounted, isElementConnected, RetainedSlot, bindBack } from './runtime/runtime.js';
export { parsePlacement } from './host/protocol/contract.js';
export type { AnchorPlacement, ElementKind } from './host/protocol/contract.js';
export { motionValue } from './motion/values.js';
export { setLanguage } from './runtime/language.js';
