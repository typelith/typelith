// The demo-ui macro project (a macro file, the same on the Node host, MacroWorker and native lith).
// Shared by the driver-macro-bundle E2E and the d62 probes that exercise native lith with a macro.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const DEMO_UI_EXPECTED_OUTPUT = '15|22|box:hello|jsx:D60=Box,tracked:count=D60,final:D60\n';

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
  }));

  writeFileSync(join(pkgDir, 'api.ts'), `
export { tracked } from "./macro.js" with { type: "macro" };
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
import { atCaller } from "lith:macro";
import { element } from "./macro.js" with { type: "macro" };
import type { VNode } from "./jsx-types.js";
export type { JSX, VNode } from "./jsx-types.js";
export interface BoxProps { readonly label: string; }
export function Box(props: BoxProps): VNode { return { tag: "box", label: props.label }; }
export function jsx(type: (props: BoxProps) => VNode, props: BoxProps): VNode {
  if (atCaller) return element(type, props);
  return type(props);
}
export const jsxs = jsx;
export function Fragment(props: { readonly label: string }): VNode { return { tag: "frag", label: props.label }; }
`);

  // The macro file (it works identically on the Node host & MacroWorker).
  writeFileSync(join(pkgDir, 'macro.ts'), `
import { BOP_ADD, TK_DECORATOR, TK_JSX_ATTR, TK_JSX_ELEM, TY_NUMBER, TY_STRING, defineFinalize, defineMacro, makeDefKey, makeModuleKey, type ExprId, type MacroObjectMember, type TirFinalizeContext, type TirMacroContext } from "@typelith/compiler/macro-sdk";
import type { BoxProps, VNode } from "./jsx-runtime.js";

export const tracked = defineMacro<<T, V>(target: ClassAccessorDecoratorTarget<T, V>, ctx: ClassAccessorDecoratorContext<T, V>) => void>(expand);
export const element = defineMacro<(type: (props: BoxProps) => VNode, props: BoxProps) => VNode>(expand);
export const finalize = defineFinalize(finish);

const prefixOf = (options: unknown): string => (options as { prefix?: string } | undefined)?.prefix ?? "NONE";

function expand(ctx: TirMacroContext): void {
const prefix = prefixOf(ctx.options);
if (ctx.reader.is(ctx.site, TK_DECORATOR)) {
  const dec = ctx.reader.readDecorator(ctx.reader.at(ctx.site, TK_DECORATOR));
  const numTy = ctx.editor.internPrimitiveType(TY_NUMBER);
  const movedInit = ctx.editor.moveNode(dec.storageInit) as ExprId;
  // Add +5 to the initial value of the @tracked accessor at declaration site.
  const nextInit = ctx.editor.binary(numTy, BOP_ADD, movedInit, ctx.editor.litNum(numTy, 5));
  ctx.editor.replaceNode(dec.storageInit, nextInit);
  ctx.emitCollection("demo", "tracked:" + dec.memberName, prefix);
  ctx.editor.replaceSiteWith(ctx.editor.block([]));
  return;
}
if (ctx.reader.is(ctx.site, TK_JSX_ELEM)) {
  const el = ctx.reader.readJsxElement(ctx.reader.at(ctx.site, TK_JSX_ELEM));
  const props: MacroObjectMember[] = [];
  for (let i = 0; i < el.attrs.length; i++) {
    const attr = ctx.reader.readJsxAttr(ctx.reader.at(el.attrs[i]!, TK_JSX_ATTR));
    if (attr.value !== 0) props.push({ name: attr.name, value: ctx.editor.moveNode(attr.value) as ExprId });
  }
  const strTy = ctx.editor.internPrimitiveType(TY_STRING);
  const propsTy = ctx.editor.internObjectType({ members: [{ name: "label", type: strTy }] });
  const propsObj = ctx.editor.object(propsTy, props);
  const tagExpr = ctx.editor.moveNode(el.tag) as ExprId;
  const call = ctx.editor.callDef(makeDefKey(makeModuleKey("demo-ui", "jsx-runtime.ts"), "jsx"), [tagExpr, propsObj], [], ctx.reader.typeOf(ctx.site));
  ctx.emitCollection("demo", "jsx:" + prefix, "Box");
  ctx.editor.replaceSiteWith(call);
}
}

function finish(ctx: TirFinalizeContext): void {
const prefix = prefixOf(ctx.options);
const keys = ctx.collections
  .filter((c) => c.namespace === "demo")
  .map((c) => c.key + "=" + c.payload)
  .sort();
keys.push("final:" + prefix);
const strTy = ctx.editor.internPrimitiveType(TY_STRING);
const arrTy = ctx.editor.internArrayType(strTy, false);
const items = keys.map((k: string) => ctx.editor.litStr(strTy, k));
const call = ctx.editor.callDef(makeDefKey(makeModuleKey("demo-ui", "api.ts"), "registerItems"), [ctx.editor.arrayLit(arrTy, items)], []);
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
import { tracked, getItems } from "demo-ui/api";
import { Box } from "demo-ui/jsx-runtime";

class Counter {
@tracked accessor count: number = 10;
}

const c = new Counter();
const initial = c.count;
c.count += 7;
const node = <Box label="hello" />;
console.log(\`\${initial}|\${c.count}|\${node.tag}:\${node.label}|\${getItems().join(",")}\`);
`);
  return tsconfig;
}
