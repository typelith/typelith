import { jsx } from './jsx-runtime.js';
export { Fragment } from './jsx-runtime.js';
export type { JSX } from './jsx-types.js';

// Automatic development JSX passes staticChildren, source and self after
// key. None of them is the native refresh declaration.
export function jsxDEV<P>(type: Parameters<typeof jsx>[0], props: P, key?: unknown,
  _staticChildren?: boolean, _source?: unknown, _self?: unknown) {
  return jsx(type, props, key);
}
