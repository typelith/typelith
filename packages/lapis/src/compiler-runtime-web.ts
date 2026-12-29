import { expression } from './runtime/runtime.js';
import { computed } from './signals/core.js';
import type { Child } from './types.js';

export type { StyleLookup } from '@lapisui/compiler/style';
export { registerWebClasses } from './host/web/web-classes.js';
export { registerWebFonts } from './host/web/web-fonts.js';
export { recipeFromJSON } from './styling/variants.js';
export { hostProps, mergeProps, restProps } from './runtime/merge-props.js';

// Web JSX has no type checker. Share the getter's first read with the reactive view so a call runs only once.
export function componentChild<T>(read: () => T): T | Child {
  const source = computed(read);
  return typeof source.peek() === 'function' ? source.value : expression(() => source.value as Child);
}
