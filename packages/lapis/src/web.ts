import type { BaseProps } from './types.js';
import type { Element } from './dom/dom-types.js';
import type { JSX } from './jsx-types.js';
interface HTMLProps extends BaseProps<Element> { [name: string]: unknown }
declare module './jsx-types.js' {
  namespace JSX { interface IntrinsicElements { [tag: string]: HTMLProps } }
}
export { registerWebClasses } from './host/web/web-classes.js';
export type { WebClassTable } from './host/web/web-classes.js';
export { registerWebFonts, webFontFaceCss } from './host/web/web-fonts.js';
export type { WebFontFace } from './host/web/web-fonts.js';
