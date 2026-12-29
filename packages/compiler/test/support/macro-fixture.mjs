// The demo-ui macro project (pure macro entry: zero compiler imports, same on the Node host, MacroWorker and native lith).
// Shared by the driver-macro-bundle E2E and the d62 probes that exercise native lith with a macro.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const DEMO_UI_EXPECTED_OUTPUT = '1|15|22|box:hello|import:D60=1,jsx:D60=Box,tracked:count=D60,final:D60\n';

/** Writes app/ (package.json, tsconfig.json, main.tsx) and app/node_modules/demo-ui under `root`; returns the tsconfig path. */
export function writeDemoUiApp(root, baseTsconfig) {
  const appDir = join(root, 'app');
  const pkgDir = join(appDir, 'node_modules', 'demo-ui');
  mkdirSync(pkgDir, { recursive: true });
  writeFileSync(join(pkgDir, 'package.json'), JSON.stringify({
    name: 'demo-ui',
    version: '0.0.0',
    type: 'module',
    exports: {
      './api': './api.ts',
      './jsx-runtime': './jsx-runtime.ts',
    },
    lith: {
      macro: {
        entry: './macro.ts',
        triggers: ['demo-ui:jsx-runtime.ts#jsx'],
        imports: ['demo-ui:api.ts#markImported'],
        decorators: ['demo-ui:api.ts#tracked'],
        finalize: true,
      },
    },
  }));

  writeFileSync(join(pkgDir, 'api.ts'), `
export function tracked<T, V>(
_target: ClassAccessorDecoratorTarget<T, V>,
_ctx: ClassAccessorDecoratorContext<T, V>,
): void {}
export const markImported = 1;
let registered: string[] = [];
export function registerItems(items: string[]): void { registered = items; }
export function getItems(): string[] { return registered; }
`);

  writeFileSync(join(pkgDir, 'jsx-types.d.ts'), `
export interface VNode { readonly tag: string; readonly label: string; }
export declare namespace JSX {
type Element = VNode;
interface ElementChildrenAttribute { children: {}; }
interface IntrinsicElements {}
}
`);

  writeFileSync(join(pkgDir, 'jsx-runtime.ts'), `
import type { VNode } from "./jsx-types.js";
export type { JSX, VNode } from "./jsx-types.js";
export interface BoxProps { readonly label: string; }
export function Box(props: BoxProps): VNode { return { tag: "box", label: props.label }; }
export function jsx(type: (props: BoxProps) => VNode, props: BoxProps): VNode { return type(props); }
export const jsxs = jsx;
export function Fragment(props: { readonly label: string }): VNode { return { tag: "frag", label: props.label }; }
`);

  // Pure macro entry (zero compiler imports, works identically on the Node host & MacroWorker).
  writeFileSync(join(pkgDir, 'macro.ts'), `
const TK_JSX_ELEM = 98;
const TK_DECORATOR = 102;
const BOP_ADD = 1;

// The macro entry is compiled by the native lith too, so it is plain static TS: the context is described structurally (node
// handles and type ids are numbers), never as any.
interface Member { name: string; type: number; flags: number; sym: number; }
interface PropArg { name: string; value: number; }
interface Decorator { storageInit: number; memberName: string; }
interface JsxElement { attrs: number[]; tag: number; }
interface JsxAttr { name: string; value: number; }
interface Reader {
  kindOf(site: number): number;
  typeOf(site: number): number;
  readDecorator(site: number): Decorator;
  readJsxElement(site: number): JsxElement;
  readJsxAttr(attr: number): JsxAttr;
}
interface Editor {
  moveNode(node: number): number;
  binary(ty: number, op: number, left: number, right: number): number;
  litNum(ty: number, value: number): number;
  litStr(ty: number, value: string): number;
  replaceNode(node: number, next: number): void;
  replaceSiteWith(node: number): void;
  block(stmts: number[]): number;
  object(ty: number, props: PropArg[]): number;
  callDef(def: string, args: number[], targs: number[], ty?: number): number;
  arrayLit(ty: number, items: number[]): number;
  exprStmt(expr: number): number;
  appendModuleStmt(stmt: number): void;
}
interface TypeTable {
  internNumber(): number;
  internString(): number;
  internArray(elem: number, readonly: boolean): number;
  internObject(shape: { members: Member[] }): number;
}
interface Collection { namespace: string; key: string; payload: string; }
interface MacroCtx {
  options?: { prefix?: string };
  importIndex: number;
  site: number;
  reader: Reader;
  editor: Editor;
  typeTable: TypeTable;
  collections: Collection[];
  emitCollection(namespace: string, key: string, payload: string): void;
}

export function macro(ctx: MacroCtx): void {
const prefix = ctx.options?.prefix ?? "NONE";
if (ctx.importIndex >= 0) {
  ctx.emitCollection("demo", "import:" + prefix, "1");
  return;
}
const kind = ctx.reader.kindOf(ctx.site);
if (kind === TK_DECORATOR) {
  const dec = ctx.reader.readDecorator(ctx.site);
  const numTy = ctx.typeTable.internNumber();
  const movedInit = ctx.editor.moveNode(dec.storageInit);
  // Add +5 to the initial value of the @tracked accessor at declaration site.
  const nextInit = ctx.editor.binary(numTy, BOP_ADD, movedInit, ctx.editor.litNum(numTy, 5));
  ctx.editor.replaceNode(dec.storageInit, nextInit);
  ctx.emitCollection("demo", "tracked:" + dec.memberName, prefix);
  ctx.editor.replaceSiteWith(ctx.editor.block([]));
  return;
}
if (kind === TK_JSX_ELEM) {
  const el = ctx.reader.readJsxElement(ctx.site);
  const props: PropArg[] = [];
  for (let i = 0; i < el.attrs.length; i++) {
    const attr = ctx.reader.readJsxAttr(el.attrs[i]!);
    if (attr.value !== 0) props.push({ name: attr.name, value: ctx.editor.moveNode(attr.value) });
  }
  const strTy = ctx.typeTable.internString();
  const propsTy = ctx.typeTable.internObject({ members: [{ name: "label", type: strTy, flags: 0, sym: 0 }] });
  const propsObj = ctx.editor.object(propsTy, props);
  const tagExpr = ctx.editor.moveNode(el.tag);
  const call = ctx.editor.callDef("demo-ui:jsx-runtime.ts#jsx", [tagExpr, propsObj], [], ctx.reader.typeOf(ctx.site));
  ctx.emitCollection("demo", "jsx:" + prefix, "Box");
  ctx.editor.replaceSiteWith(call);
}
}

export function finalize(ctx: MacroCtx): void {
const prefix = ctx.options?.prefix ?? "NONE";
const keys = ctx.collections
  .filter((c: Collection) => c.namespace === "demo")
  .map((c: Collection) => c.key + "=" + c.payload)
  .sort();
keys.push("final:" + prefix);
const strTy = ctx.typeTable.internString();
const arrTy = ctx.typeTable.internArray(strTy, false);
const items = keys.map((k: string) => ctx.editor.litStr(strTy, k));
const call = ctx.editor.callDef("demo-ui:api.ts#registerItems", [ctx.editor.arrayLit(arrTy, items)], []);
ctx.editor.appendModuleStmt(ctx.editor.exprStmt(call));
}
`);

  writeFileSync(join(appDir, 'package.json'), JSON.stringify({
    name: 'd60-app',
    version: '0.0.0',
    type: 'module',
    dependencies: { 'demo-ui': '0.0.0' },
    lith: {
      macros: { 'demo-ui': { prefix: 'D60' } },
    },
  }));
  const tsconfig = join(appDir, 'tsconfig.json');
  writeFileSync(tsconfig, JSON.stringify({
    extends: baseTsconfig,
    compilerOptions: {
      jsx: 'react-jsx',
      jsxImportSource: 'demo-ui',
      moduleResolution: 'bundler',
      moduleDetection: 'force',
    },
    files: ['main.tsx'],
  }));
  writeFileSync(join(appDir, 'main.tsx'), `
import { tracked, markImported, getItems } from "demo-ui/api";
import { Box } from "demo-ui/jsx-runtime";

class Counter {
@tracked accessor count: number = 10;
}

const c = new Counter();
const initial = c.count;
c.count += 7;
const node = <Box label="hello" />;
console.log(\`\${markImported}|\${initial}|\${c.count}|\${node.tag}:\${node.label}|\${getItems().join(",")}\`);
`);
  return tsconfig;
}
