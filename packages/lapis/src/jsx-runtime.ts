import { atCaller, jsx as jsxMacro } from '#macros';
import { childPath } from './signals/refresh.js';
import { ComponentView, ElementView, ExpressionView } from './runtime/runtime.js';
import { Else } from './runtime/control.js';
import type { ElementProps } from './runtime/runtime.js';
import type { ElementKind } from './host/protocol/contract.js';
import type { Component, Child, ViewProps, TextProps, ImageProps, IconProps, InputProps, TextAreaProps, ScrollProps } from './types.js';
export function jsx<P>(type: ElementKind | Component<never>, props: P, key?: unknown, declaration?: string, ambiguous?: boolean): Child {
  if (atCaller) return jsxMacro(type, props, key, declaration, ambiguous) as Child;
  // Automatic JSX extracts key. Keep all
  // other properties (notably reactive getters) on the original object.
  const target = (props ?? {}) as P;
  if (key !== undefined && declaration === undefined) (target as { key?: unknown }).key = key;
  if (typeof type === 'string') return new ElementView(type, target as unknown as ElementProps);
  // <Else> is recognised by its parent <Show> / <Switch> without running anything: it is never a lazy component.
  if (type === Else) return Else(target as { children?: Child });
  const identity = declaration && (!ambiguous || key !== undefined)
    ? childPath(declaration, key === undefined ? '' : typeof key + ':' + String(key)) : undefined;
  return new ComponentView(type as Component<P>, target, identity);
}
export const jsxs = jsx;
export function Fragment(props: { children?: Child }): Child { return new ExpressionView(()=>props.children); }
export type { JSX } from './jsx-types.js';

export { expression } from './runtime/runtime.js';
// Lapis-compiler lowers native built-in JSX elements to these host commands; the re-export keeps commands.ts in every
// program that has JSX (the macro imports the commands by their canonical keys, @lapisui/core:src/dom/commands.ts#…).
export { hostElement, hostElementAt, component, componentKeyed } from './dom/commands.js';
