import { copyFileSync, cpSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { fileEntry } from "../../packages/compiler/src/fe/macro-worker.ts";
import { loadNodeTypedMacro } from "../../packages/host-node/src/typed-macro.mjs";

const LITH = resolve(import.meta.dirname, "../..");
const LAPIS_SRC = join(LITH, "packages/lapis/src");
const LAPIS_I18N_SRC = join(LITH, "packages/i18n/src");

// Spine snapshots include source positions, so the emitted whitespace and comments are part of each profile.
export const spineProfile = {
  state: `export const state = { styles: [] as number[], classNames: "", classIds: [] as number[], classDev: false, literals: new Map<string, number>(), icons: "" };`,
  surfaceComment: "",
  refreshBody: "",
  imagePrefix: "",
  keyframeType: "Record<string, Record<string, string | number>>",
  motionValue: `export class MotionValue { constructor(public value: number) {} }`,
  elementProps: `export interface BaseProps {
  id?: string | undefined;
  key?: string | number | undefined;
  class?: unknown;
  style?: Record<string, string | number | undefined> | undefined;
  onClick?: (() => void) | undefined;
  use?: readonly Attachment[] | undefined;
  ref?: ((el: unknown) => void) | undefined;
  children?: Child;
}
// Accessibility is an attachment (the real surface is lapis/src/a11y/attach.ts); the shim keeps the option names a spine uses
export interface A11yOptions { role?: string | undefined; tabIndex?: number | undefined; label?: string | undefined; }
export interface Attachment { readonly options: A11yOptions; }
export function a11y(options: A11yOptions): Attachment { return { options }; }`,
  element: `export function Icon(props: BaseProps & { name: string }): JsxNode { return { tag: "icon", props }; }`,
  jsxKey: ", _key?: string | number",
  componentComment: "",
  intrinsicAttributes: "  interface IntrinsicAttributes { key?: string | number | undefined; }\n",
  elementExports: `export { View, Text, Icon, a11y } from "./dom/elements.js";
export type { Attachment, A11yOptions } from "./dom/elements.js";`,
  keyframesExport: 'export { keyframes } from "./motion/keyframes.js";\n',
};

export const e2eProfile = {
  state: `export const state = {
  styles: [] as number[],
  classNames: "",
  classIds: [] as number[],
  classDev: false,
  literals: new Map<string, number>(),
  icons: "",
};`,
  surfaceComment: "// One surface here: run the per-surface registrations once, now (the real host also keeps them for later scenes).\n",
  refreshBody: ' console.log("registered refresh"); ',
  imagePrefix: "\n",
  keyframeType: "Record<string, unknown>",
  motionValue: `export class MotionValue {
  constructor(public value: number) {}
}`,
  elementProps: `export interface BaseProps { class?: string | readonly unknown[]; children?: Child; }`,
  element: `export function Button(props: BaseProps & { disabled?: boolean }): JsxNode { return { tag: "button", props }; }`,
  jsxKey: "",
  componentComment: "// a component site calls the component directly inside the build closure\n",
  intrinsicAttributes: "",
  elementExports: `export { View, Text, Button } from "./dom/elements.js";`,
  keyframesExport: "",
};

/**
 * Create a temporary pure-TS lapis runtime shim package (named "@lapisui/core") that uses the REAL packages/lapis/src/signals/*
 * and packages/lapis/src/styling/class.ts while providing pure-TS runtime implementations of JSX / dom / adapter / values
 * (exact signatures of packages/lapis/src/*) so JSX + finalize + @typelith/i18n can be BOTH verified AND executed natively
 * without requiring a GPU / lith:native:lapis native crate.
 */
export function writePureLapisRuntime(dir, profile) {
  const lapisDir = join(dir, "node_modules", "@lapisui/core");
  for (const part of ["styling", "motion", "dom", "runtime", "host/native", "host/resources"]) mkdirSync(join(lapisDir, "src", part), { recursive: true });

  writeFileSync(join(lapisDir, "package.json"), JSON.stringify({
    name: "@lapisui/core", version: "0.0.0", type: "module", imports: { "#macros": "./src/macros-native.ts" },
  }));
  copyFileSync(join(LAPIS_SRC, "macros-native.ts"), join(lapisDir, "src", "macros-native.ts"));
  // Copy the REAL signals implementation and class.ts verbatim from packages/lapis/src!
  cpSync(join(LAPIS_SRC, "signals"), join(lapisDir, "src", "signals"), { recursive: true });
  copyFileSync(join(LAPIS_SRC, "styling/class.ts"), join(lapisDir, "src", "styling", "class.ts"));

  writeFileSync(join(lapisDir, "src", "host", "native", "session.ts"), `
import { atCaller, iconOf as iconOfMacro, styleOf as styleOfMacro } from "#macros";
export type StyleId = number;
export type IconId = number;
${profile.state}
export function registerStyles(table: number[]): void { state.styles = table; }
export function registerClasses(names: string, ids: number[]): void { state.classNames = names; state.classIds = ids; }
export function registerClassMode(dev: boolean): void { state.classDev = dev; }
export function registerClassLiterals(literals: string[], ids: number[]): void {
  for (let i = 0; i < literals.length; i++) state.literals.set(literals[i]!, ids[i]!);
}
export function registerAttrVariants(_preds: string[]): void {}
export function registerGroupVariants(_data: number[]): void {}
export function registerFocusRing(_light: number, _dark: number): void {}
export function registerIcons(data: string): void { state.icons = data; }
export function registerFont(_data: string): void {}
export function registerFontFamilies(_spec: string): void {}
export function classStyle(s: string): StyleId { return state.literals.get(s) ?? 0; }
export function styleOf(classes: string): StyleId { if (atCaller) return styleOfMacro(classes) as StyleId; return classStyle(classes); }
export function iconOf(name: string): IconId { if (atCaller) return iconOfMacro(name) as IconId; return 0; }
${profile.surfaceComment}export function registerSurfaceProgram(setup: () => void): void { setup(); }
`);

  writeFileSync(join(lapisDir, "src", "host", "native", "adapter.ts"), `
import "../../styling/native-style.js";
export function registerRefresh(_boot: string): void {${profile.refreshBody}}
const iconIds = new Map<string, number>();
const kfIds = new Map<string, number>();
export function iconNames(names: string | readonly string[], ids: number[]): void {
  const list = typeof names === "string" ? names.split(" ") : names;
  for (let i = 0; i < list.length; i++) iconIds.set(list[i]!, ids[i]!);
}
export function iconIdOf(name: string): number { return iconIds.get(name) ?? 0; }
export function keyframeNames(names: string | readonly string[], ids: number[]): void {
  const list = typeof names === "string" ? names.split(" ") : names;
  for (let i = 0; i < list.length; i++) kfIds.set(list[i]!, ids[i]!);
}
export function keyframeIdOf(name: string): number { return kfIds.get(name) ?? 0; }
`);

  writeFileSync(join(lapisDir, "src", "host", "resources", "image.ts"), `${profile.imagePrefix}export function registerImages(): void {}
`);

  writeFileSync(join(lapisDir, "src", "styling", "native-style.ts"), `
export function styleTable(_names: string, _spec: number[], _enumNames: string, _enumCodes: number[]): void {}
`);
  writeFileSync(join(lapisDir, "src", "motion", "keyframes.ts"), `
import { atCaller, keyframes as keyframesMacro } from "#macros";
export function keyframes(frames: ${profile.keyframeType}): number { if (atCaller) return keyframesMacro(frames) as number; return 0; }
`);

  writeFileSync(join(lapisDir, "src", "motion", "values.ts"), `
import { atCaller, compositorFn as compositorFnMacro, derive as deriveMacro } from "#macros";
export interface CompositorFn<R> { readonly ir: readonly number[]; readonly fn: (...args: number[]) => R; }
${profile.motionValue}
export function motionValue(v: number): MotionValue { return new MotionValue(v); }
export function derive(inputs: readonly MotionValue[], f: CompositorFn<number> | ((...args: number[]) => number)): { readonly irLen: number; readonly out: number } {
  if (atCaller) return deriveMacro(inputs, f) as never;
  const fn = typeof f === "function" ? f : f.fn;
  const irLen = typeof f === "function" ? 0 : f.ir.length;
  const args: number[] = [];
  for (let i = 0; i < inputs.length; i++) args.push(inputs[i]!.value);
  return { irLen, out: fn(...args) };
}
export function compositorFn<R>(f: CompositorFn<R> | ((...args: number[]) => R)): CompositorFn<R> {
  if (atCaller) return compositorFnMacro(f) as never;
  if (typeof f === "function") return { ir: [], fn: f };
  return f;
}
`);

  writeFileSync(join(lapisDir, "src", "dom", "elements.ts"), `
import type { Child, ElementKind, JsxNode } from "../jsx-runtime.js";
${profile.elementProps}
export function View(props: BaseProps): JsxNode { return { tag: "view", props }; }
export function Text(props: BaseProps): JsxNode { return { tag: "text", props }; }
${profile.element}
export type { ElementKind };
`);

  writeFileSync(join(lapisDir, "src", "jsx-runtime.ts"), `
import { atCaller, jsx as jsxMacro } from "#macros";
export type ElementKind = "view" | "text" | "button" | "image" | "icon" | "input" | "textarea" | "scroll" | "break" | "link" | "path";
export interface JsxNode { readonly tag: string; readonly props: unknown; }
export type Child = string | number | boolean | null | undefined | JsxNode | readonly Child[];
export type Component<P> = (props: P) => Child;
export function jsx<P>(type: ElementKind | Component<never>, props: P${profile.jsxKey}): Child {
  if (atCaller) return jsxMacro(type, props${profile.jsxKey === "" ? "" : ", _key"}) as Child;
  if (typeof type === "string") return { tag: type, props };
  return (type as Component<P>)(props);
}
export const jsxs = jsx;
export function Fragment(props: { children?: Child }): Child { return { tag: "fragment", props }; }
export { hostElement, hostElementAt, component, componentKeyed } from "./dom/commands.js";
export { expression } from "./runtime/runtime.js";
export type { JSX } from "./jsx-types.js";
`);

  // A dynamic child is expression(() => e) (packages/lapis/src/runtime/runtime.ts), a region printed like the Fragment it replaces
  writeFileSync(join(lapisDir, "src", "runtime", "runtime.ts"), `
import type { Child, JsxNode } from "../jsx-runtime.js";
export function expression(read: () => Child): Child { const node: JsxNode = { tag: "fragment", props: { children: read() } }; return node; }
`);
  writeFileSync(join(lapisDir, "src", "dom", "attr-ids.ts"), `
const names: string[] = [];
export function attrId(name: string): number { const at = names.indexOf(name); if (at >= 0) return 1000 + at; names.push(name); return 999 + names.length; }
`);

  // Built-in JSX elements lower to host commands (packages/lapis/src/dom/commands.ts); this shim records what an element
  // sets so the program can print the tree (same exported names and parameter shapes as the real module).
  writeFileSync(join(lapisDir, "src", "dom", "commands.ts"), `
import type { Child, JsxNode } from "../jsx-runtime.js";
import { attrId } from "./attr-ids.js";
export { attrId };
const KINDS = ["view", "text", "button", "image", "icon", "input", "textarea", "scroll", "break", "link"];
export type AttrValue = string | number | boolean | undefined;
export class HostNode { cls: string | undefined = undefined; kids: Child = undefined; }
export function hostElement(kind: number, build: (n: HostNode) => void): Child {
  const n = new HostNode();
  build(n);
  const node: JsxNode = { tag: KINDS[kind]!, props: { class: n.cls, children: n.kids } };
  return node;
}
export function hostElementAt(kind: number, build: (n: HostNode) => void, _site: (make: () => void) => void, _classSite: (make: () => void) => void): Child { return hostElement(kind, build); }
export function setClass(n: HostNode, literal: string): void { n.cls = literal; }
export function classEffect(n: HostNode, read: () => unknown): void { const v = read(); n.cls = typeof v === "string" ? v : undefined; }
export function children(n: HostNode, c: Child): void { n.kids = c; }
export function setAttr(_n: HostNode, _attr: number, _v: AttrValue): void {}
export function attrEffect(_n: HostNode, _attr: number, read: () => AttrValue): void { read(); }
export function attrNamed(_n: HostNode, _name: string, read: () => AttrValue): void { read(); }
export function listen(_n: HostNode, _event: number, _fn: unknown): void {}
export function setStyleProp(_n: HostNode, _prop: number, _v: unknown): void {}
export function styleEffect(_n: HostNode, _prop: number, read: () => unknown): void { read(); }
export function styleObject(_n: HostNode, read: () => unknown): void { read(); }
export function ref(_n: HostNode, _r: unknown): void {}
export function attach(_n: HostNode, _read: () => unknown): void {}
export function autofocus(_n: HostNode, _v: boolean | undefined): void {}
export function filterEffect(_n: HostNode, _read: () => unknown): void {}
export function clipEffect(_n: HostNode, _read: () => unknown): void {}
export function srcEffect(_n: HostNode, _read: () => unknown): void {}
export function scrollAxis(_n: HostNode, _axis: number, _read: () => unknown, _quiet: boolean): void {}
export function behaviors(_n: HostNode): void {}
export function setClassStyle(n: HostNode, literal: string, _style: number): void { n.cls = literal; }
${profile.componentComment}export function component(_declaration: string, build: () => Child): Child { return build(); }
export function componentKeyed<K>(_declaration: string, key: K, build: (key: K) => Child): Child { return build(key); }
`);

  writeFileSync(join(lapisDir, "src", "jsx-types.d.ts"), `
import type { Child } from "./jsx-runtime.js";
export declare namespace JSX {
  type Element = Child;
${profile.intrinsicAttributes}  interface ElementChildrenAttribute { children: {}; }
  interface IntrinsicElements {}
}
`);

  writeFileSync(join(lapisDir, "src", "index.ts"), `
${profile.elementExports}
export { cls } from "./styling/class.js";
export { registerRefresh } from "./host/native/adapter.js";
export { styleOf, classStyle, state as domState } from "./host/native/session.js";
${profile.keyframesExport}export { motionValue, derive, compositorFn, MotionValue } from "./motion/values.js";
export type { CompositorFn } from "./motion/values.js";
export type { Child, JsxNode } from "./jsx-runtime.js";
export function refresh(): void {}
`);

  return lapisDir;
}

export function writeRealI18nPackage(dir) {
  const i18nDir = join(dir, "node_modules", "@typelith", "i18n");
  mkdirSync(join(i18nDir, "src"), { recursive: true });
  writeFileSync(join(i18nDir, "package.json"), JSON.stringify({ name: "@typelith/i18n", version: "0.0.0", type: "module" }));
  for (const f of ["index.ts", "internal.ts", "runtime.ts", "rich.ts", "format.ts", "macro.d.ts", "macro-native.ts", "lith-macro.ts", "missing.ts"]) {
    copyFileSync(join(LAPIS_I18N_SRC, f), join(i18nDir, "src", f));
  }
  return i18nDir;
}

const MACRO_FILES = [
  ["@lapisui/compiler/lith-macro", "@lapisui/compiler:src/lith-macro.ts", join(LITH, "packages/lapis-compiler/src/lith-macro.ts")],
  ["@typelith/i18n/lith-macro", "@typelith/i18n:src/lith-macro.ts", join(LAPIS_I18N_SRC, "lith-macro.ts")],
];
/** The module keys of the macro files, which is what options are given to. */
export const [LAPIS_MACROS, I18N_MACROS] = MACRO_FILES.map(([, key]) => key);
/** Where the runtime of `writePureLapisRuntime` finds its macros. */
export const macroPaths = Object.fromEntries(MACRO_FILES.slice(0, 1).map(([name, , file]) => [name, [file]]));
/** The macros of Lapis and i18n, loaded as the Node host loads them for `lith build`: only its loader resolves their `./x.js` and `#sys` imports. */
export async function loadLapisMacros() {
  return Promise.all(MACRO_FILES.map(async ([, key, file]) => fileEntry(key, (await loadNodeTypedMacro(file)).exports)));
}
