// For the two host projects and packages/video/tsconfig.json. Not in packages/tsconfig: that package's project takes every file beside it.
// Platform files import lapis, whose natives are declared by its built archive, and
// lith.web.d.ts cannot stand beside the DOM. The names are untyped here; lapis is checked against them when it is built.
declare module "lith:native:lapis" {
  export const onHotReload: any;
  export const clipboardOffers: any;
  export const clipboardReadKind: any;
  export const createLapisHost: any;
  export type LapisCompositor = any;
}
