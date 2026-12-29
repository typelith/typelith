// Native collection modules only. TIR calls the canonical definitions directly.
export type { StyleLookup } from '@lapisui/compiler/style';
export { iconNames } from './host/native/adapter.js';
export { styleTable } from './styling/native-style.js';
export { registerStyles as styles, registerClasses as classes, registerClassLiterals as classLiterals, registerClassMode as classMode, registerAttrVariants as attrVariants, registerGroupVariants as groupVariants, registerIcons as icons, registerFont as fonts, registerFontFamilies as fontFamilies, registerFocusRing as focusRing } from './host/native/session.js';
export { registerImages as images } from './host/resources/image.js';
// Types of the resource handle constants in the collection module.
export type { ImageSource, ImageLoader } from './graphics/assets.js';
// The host commands native built-in JSX elements lower to (lapis-compiler).
export { HostNode, hostElement, hostElementAt, setAttr, attrEffect, attrNamed, attrList, filterEffect, srcEffect, setClass, classEffect, styleEffect, setStyleProp, styleObject, listen, scrollAxis, behaviors, ref, attach, autofocus, children } from './dom/commands.js';
export { attrId } from './dom/attr-ids.js';
export { recipeFromJSON } from './styling/variants.js';
