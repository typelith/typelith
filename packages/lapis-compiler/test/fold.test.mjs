// @lith-internals
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as ts from "../../../tools/lib/typescript.mjs";
import { transform, TransformError, CollectionError, decodeMappings } from '../dist/lapis-compiler/src/transform.js';
import { FIELDS, BIT, BIT2, BIT3, BIT4, KIND, PROPS } from '../dist/lapis-compiler/src/generated/style-fields.js';
import { NAMES } from '../dist/lapis-compiler/src/style-props.js';
import { parseTheme, ThemeError } from '../dist/lapis-compiler/src/theme.js';
import { lapis, T, macro, contributions, commands, valueOf } from './support/lapis-segment.mjs';
import { createContext, nativeModule } from './support/native-module.mjs';

function collect(ctx, text, file) {
  const result = transform({text, file, options: {theme: ctx.theme}});
  ctx.add(result.collections);
  return result;
}

// Style and icon validation runs on typed JSX in the native macro.
function nativeElement(f, tag, props, options) {
  const site = f.jsx('@lapisui/core:src/dom/elements.ts#' + tag, props);
  return f.run(macro, site, options);
}

function returned(reader, fn) {
  const body = reader.readArrowFn(fn).body;
  const stmts = reader.readBlockStmts(body);
  assert.equal(stmts.length, 1);
  return reader.readReturn(stmts[0]);
}


test('generated style identities derive from Rust schema, including masks and negative flags', () => {
  const schema = JSON.parse(readFileSync(new URL('../../../crates/lapis/style-fields.json', import.meta.url)));
  assert.deepEqual(FIELDS, schema.fields.map(field => field.name));
  assert.deepEqual(Object.values(BIT), schema.masks.mask1.map(mask => mask.bit));
  assert.deepEqual(Object.values(BIT2), schema.masks.mask2.map(mask => mask.bit));
  assert.deepEqual(Object.values(BIT3), schema.masks.mask3.filter(mask => !mask.name.endsWith('_DEFAULT')).map(mask => mask.bit));
  assert.deepEqual(Object.values(BIT4), schema.masks.mask4.map(mask => mask.bit));
  for (const prop of schema.props) assert.deepEqual(PROPS[prop.id], [prop.name, KIND[prop.kind], (prop.neg ? 1 : 0) | (prop.noSpring ? 2 : 0)]);
  assert.equal(NAMES.has('constructor'), false);
});

test('class and icon registration share the existing parser and target the compiler registration entry', () => {
  const ctx = createContext();
  const { code } = collect(ctx, 'import {View,Icon} from "@lapisui/core"; const element=<View class="flex gap-2 hover:bg-blue-500"><Icon name="search"/></View>;', 'a.tsx');
  assert.match(code, /@lapisui\/core\/jsx-runtime/);
  assert.match(code, /"flex gap-2 hover:bg-blue-500"/);
  const f = lapis();
  assert.deepEqual(nativeElement(f, 'View', {class: f.str('flex gap-2 hover:bg-blue-500')}).diagnostics, []);
  assert.deepEqual(nativeElement(f, 'Icon', {name: f.str('search')}).diagnostics, []);
  ctx.add(contributions(f.w));
  const module = nativeModule(ctx);
  assert.match(module, /registerStyles\(\[/);
  assert.match(module, /registerClasses\("flex gap-2 hover:bg-blue-500", \[2, 3, 4\]\)/);
  assert.match(module, /iconNames\("search", \[1\]\)/);
  assert.match(module, /registerIcons\(/);
  assert.throws(() => transform({text:'import {View} from "@lapisui/core";const n=<View class="no-such-class"/>;', file:'bad.tsx'}), TransformError);
  const bad = lapis();
  const {diagnostics} = nativeElement(bad, 'Icon', {name: bad.str('no-such-icon')});
  assert.equal(diagnostics.length, 1);
  assert.match(diagnostics[0].message, /unknown icon 'no-such-icon'/);
});

test('style literals validate through the shared parser; the Web emits object-literal getters, native one command per property', () => {
  const source = 'import {View} from "@lapisui/core";const n=<View style={{width:32,opacity:state.opacity,padding:"1rem"}}/>;';
  const {code} = transform({text: source, file: 'a.tsx'});
  assert.match(code, /get "style"\(\) \{ return \{ width: 32, opacity: state\.opacity, padding: "1rem" \}; \}/);
  const sf = ts.parse('output.ts',code);
  let objectGetters=0,classes=0;
  const visit=node=>{if(ts.isObjectLiteralExpression(node))objectGetters+=node.properties.filter(ts.isGetAccessorDeclaration).length;if(ts.isClassDeclaration(node)||ts.isClassExpression(node))classes++;node.forEachChild(visit);};visit(sf);
  assert.equal(objectGetters,1);assert.equal(classes,0);

  const f = lapis();
  const style = f.object({width:f.num(32), opacity:f.input('opacity', f.n), padding:f.str('1rem')});
  const native = nativeElement(f, 'View', {style});
  assert.deepEqual(native.diagnostics, []);
  // Natively a style literal is one command per property (style table index), no props / style literal class
  const decls = Array.from({length:f.w.declCount}, (_, i) => f.w.getDecl(i));
  assert.deepEqual(decls.filter(d => d.kind === T.DECL_GETTER).map(d => d.name), []);
  const host = f.calls().filter(c => f.w.is(c, T.TK_CALL) && f.target(c) === '@lapisui/core:src/dom/commands.ts#hostElement').at(-1);
  const keys = [...NAMES.keys()];
  assert.deepEqual(commands(f, native.reader, host).map(c => [c.name, c.args.length ? keys[native.reader.readNum(c.args[0])] : undefined]),
    ['width', 'opacity', 'padding'].sort((a, b) => keys.indexOf(a) - keys.indexOf(b)).map(k => ['setStyleProp', k]));
  const ctx = createContext();
  ctx.add(contributions(f.w));
  assert.match(nativeModule(ctx),/styleTable\("width height/);
  for (const [name, value] of [['width','bad'],['opacity',2],['position','floating'],['padding','2px 3px'],['constructor',3]]) {
    const bad = lapis();
    const style = bad.object({[name]:typeof value === 'string' ? bad.str(value) : bad.num(value)});
    const {diagnostics} = nativeElement(bad, 'View', {style});
    assert.equal(diagnostics.length, 1, name);
    assert.match(diagnostics[0].message, /style/);
    assert.ok(diagnostics[0].message.includes(name));
  }
  const fixed = lapis();
  assert.deepEqual(nativeElement(fixed, 'View', {style:fixed.object({position:fixed.str('fixed')})}).diagnostics, []);
});

test('source maps preserve untouched positions and map JSX calls back to their source', () => {
  const source='import {View} from "@lapisui/core";\nconst n=1;\nconst v=<View>{n}</View>;\nconsole.log(n);\n';
  const result=transform({text:source, file:'/x/a.tsx'});
  const map=result.map;
  assert.equal(map.sourcesContent[0],source);assert.deepEqual(map.sources,['/x/a.tsx']);
  const lines=decodeMappings(map.mappings), output=result.code.split('\n');
  const location=text=>{const line=output.findIndex(value=>value.includes(text));const column=output[line].indexOf(text);return lines[line].filter(segment=>segment[0]<=column).at(-1);};
  assert.equal(location('console.log(n)')[2],3);
  const jsx=location('_lapis_1.jsx(');
  assert.equal(jsx[2],2);assert.equal(jsx[3],source.split('\n')[2].indexOf('<View>'));
});

test('Web stylesheet derives layout, colors, state/media and theme variables from the native class records', () => {
  const ctx=createContext();
  collect(ctx, 'import {View} from "@lapisui/core";const v=<View class="flex p-2 w-1/2 hover:bg-blue-500 sm:flex-col dark:text-white group-hover:opacity-50 aria-checked:p-4"/>;', 'web.tsx');
  const css=ctx.cssModule();
  assert.match(css,/\.l[0-9a-z]+\{display:flex\}/);
  for(const side of ["top","right","bottom","left"])assert.match(css,new RegExp("\\.l[0-9a-z]+\\{padding-"+side+":var\\(--spacing-2, 0\\.5rem\\)\\}"));
  assert.match(css,/width:50%/);
  assert.match(css,/:where\(:hover\)\{background-color:var\(--color-blue-500, #3b82f6ff\)\}/);
  assert.match(css,/@media \(min-width: 640px\).*flex-direction:column/);
  assert.match(css,/@container style\(--lapis-color-scheme: dark\)/);
  assert.match(css,/:where\(\.group:hover\) .*opacity:0\.5/);
  assert.match(css,/\[aria-checked="true"\].*padding-top:var\(--spacing-4, 1rem\)/);
  assert.equal(css,ctx.cssModule());
});

test('Web stylesheet rejects unsupported animation records rather than silently dropping them', () => {
  // A theme keyframe id has no Web equivalent. Both outputs must report the typed JSX position.
  const theme = 'export default { keyframes: { fade: { "0%": { opacity: 0 }, "100%": { opacity: 1 } } }, animation: { fade: "fade 1s linear" } };';
  const ctx = createContext(parseTheme(theme));
  const f = lapis('app:animate.tsx');
  const site = f.w.withPosOrigin(42, T.NO_NODE, () => f.jsx('@lapisui/core:src/dom/elements.ts#View', {class:f.str('animate-fade')}));
  const project = { dev: false, dir: '/app', locales: ['en'], readText: file => file === '/app/lith.theme.ts' ? theme : undefined };
  assert.deepEqual(f.run(macro, site, { project }).diagnostics, []);
  ctx.add(contributions(f.w));
  assert.doesNotThrow(() => nativeModule(ctx, { theme }));
  const diagnostic = error => error instanceof CollectionError && /^app:animate\.tsx:0:42: Web CSS extraction does not support 'animate-fade'/.test(error.message);
  assert.throws(() => ctx.cssModule(), diagnostic);
  assert.throws(() => ctx.webModule(), diagnostic);
});

test('dynamic icon candidates and data hooks preserve registration and reactive props', () => {
  const ctx = createContext();
  const result = collect(ctx, 'import {Icon,View} from "@lapisui/core";const names=["search","check"];const icon=<Icon name={names[index.value]}/>;const row=<View data-state={state.value} data-selected={selected.value}/>;', 'hooks.tsx');
  assert.match(result.code, /get "name"\(\) \{ return names\[index\.value\]; \}/);
  assert.match(result.code, /get "data-state"\(\) \{ return state\.value; \}/);
  assert.match(result.code, /get "data-selected"\(\) \{ return selected\.value; \}/);
  const f = lapis();
  const type = f.tt.internUnion(['search','check'].map(word => f.tt.internLitString(word)));
  assert.deepEqual(nativeElement(f, 'Icon', {name:f.input('name',type)}).diagnostics, []);
  const attributes = {'data-state': f.input('state', f.s), 'data-selected': f.input('selected', f.tt.internPrimitive(T.TY_BOOLEAN))};
  const {reader, diagnostics} = nativeElement(f, 'View', attributes);
  assert.deepEqual(diagnostics, []);
  // Each data-* hook is one attrEffect on its fixed attribute id, reading the original expression
  // a plain binding is read once at mount (a getter of it could never rerun either); data-state / data-selected are fixed ids
  const site = f.calls().filter(c => f.w.is(c, T.TK_CALL) && f.target(c) === '@lapisui/core:src/dom/commands.ts#hostElement').at(-1);
  assert.deepEqual(commands(f, reader, site).filter(c => c.name !== 'behaviors').map(c => [c.name, reader.readNum(c.args[0]), valueOf(f, reader, c.args[1])]),
    [['setAttr', 31, attributes['data-state']], ['setAttr', 38, attributes['data-selected']]]);
  ctx.add(contributions(f.w));
  assert.match(nativeModule(ctx),/iconNames\("search check", \[1, 2\]\)/);
});

test('template candidates retain whole static words and exclude interpolation fragments',()=>{
 // a template literal directly in class={…} is a compile error (dx-checks.test.mjs); one assembled in a variable
 // still contributes its whole static words to the module's candidates
 const ctx=createContext();
 collect(ctx, 'import {View} from "@lapisui/core";const cls=`p-2 ${active.value?"bg-blue-500":"bg-white"} gap-2 w-${size.value}`;const v=<View class={cls}/>;','template.tsx');
 const registered=nativeModule(ctx);
 assert.match(registered,/registerClasses\("bg-blue-500 bg-white gap-2 p-2", \[/);
 assert.equal(ctx.cands.has('w-'),false);
});

test('native keyframe IDs and declarations lower to registered keys, and Web rejects native IDs', async () => {
  const text = 'export default { keyframes: { wiggle: { from: { rotate: "0deg" }, to: { rotate: "3deg" } } }, animation: { wiggle: "wiggle 1s linear" } };';
  const theme = parseTheme(text);
  const project = {dir:'/app', dev:false, locales:['en'], readText:file => file === '/app/lith.theme.ts' ? text : undefined};
  const frames = f => f.object({from:f.object({opacity:f.num(0)}), to:f.object({opacity:f.num(1)})});
  const bad = lapis();
  const invalid = nativeElement(bad, 'View', {style:bad.object({animationName:bad.str('wiggle')})});
  assert.match(invalid.diagnostics[0].message, /no keyframes with this name/);

  const themed = lapis('app:animation.tsx');
  const site = themed.w.withPosOrigin(49, T.NO_NODE, () => themed.jsx('@lapisui/core:src/dom/elements.ts#View', {class:themed.str('animate-wiggle')}));
  assert.deepEqual(themed.run(macro, site, {project}).diagnostics, []);
  const animation = createContext(theme);
  animation.add(contributions(themed.w));
  const diagnostic = error => error instanceof CollectionError && /^app:animation\.tsx:0:49: Web CSS extraction does not support 'animate-wiggle'.*use motion/.test(error.message);
  assert.throws(() => animation.cssModule(), diagnostic);
  assert.throws(() => animation.webModule(), diagnostic);
  assert.doesNotThrow(() => nativeModule(animation, { theme: text }));

  const ids = [];
  const inputs = {
    number: f => f.num(16),
    theme: f => f.str('wiggle'),
    dynamic: f => f.input('resource', f.n),
    object: frames,
    none: f => f.str('none'),
  };
  for (const [kind, input] of Object.entries(inputs)) {
    const f = lapis('app:animation.tsx');
    const animationName = input(f);
    const {reader, diagnostics} = nativeElement(f, 'View', {style:f.object({animationName})}, {project});
    assert.deepEqual(diagnostics, []);
    const site = f.calls().find(c => f.w.is(c, T.TK_CALL) && f.target(c) === '@lapisui/core:src/dom/commands.ts#hostElement');
    const [style] = commands(f, reader, site);
    assert.ok(style.name === 'setStyleProp' || style.name === 'styleEffect', style.name);
    const value = valueOf(f, reader, style.args[1]);
    const ctx = createContext(theme);
    ctx.add(contributions(f.w));
    const module = nativeModule(ctx, { theme: text });
    if (kind === 'theme' || kind === 'object') {
      assert.equal(f.target(value), '@lapisui/core:src/host/native/adapter.ts#keyframeIdOf');
      const key = reader.readStr(f.arg(value, 0));
      assert.match(key, /^K_[0-9a-f]{16}$/);
      assert.ok(module.includes('keyframeNames("' + key + '", [16]);'));
      ids.push(ctx.constants.get(key));
    } else {
      assert.equal(value, animationName);
      if (kind === 'none') {
        assert.equal(reader.readStr(value), 'none');
        assert.doesNotThrow(() => ctx.cssModule());
      } else if (kind === 'number') {
        ids.push(reader.readNum(value));
      } else {
        assert.equal(f.w.typeOf(value), f.n);
      }
    }
  }

  const f = lapis();
  const call = f.call('@lapisui/core:src/motion/keyframes.d.ts#keyframes', f.n, [frames(f)]);
  const {reader, diagnostics} = f.run(macro, call);
  assert.deepEqual(diagnostics, []);
  assert.equal(f.target(call), '@lapisui/core:src/host/native/adapter.ts#keyframeIdOf');
  const key = reader.readStr(f.arg(call, 0));
  assert.match(key, /^K_[0-9a-f]{16}$/);
  const ctx = createContext();
  ctx.add(contributions(f.w));
  assert.ok(nativeModule(ctx).includes('keyframeNames("' + key + '", [16]);'));
  ids.push(ctx.constants.get(key));
  const local = 'function keyframes(x:object){return 0}const k=keyframes({});';
  assert.equal(transform({file:'local.ts', text:local}).code, local);

  // The Web host guards the actual numeric value, including values only known at runtime.
  const {WebHost} = await import('../../lapis/dist/host/web/web.js');
  const {Document} = await import('../../lapis/test/ui/dom-fixture.mjs');
  const host = new WebHost(new Document().body);
  const node = host.createElement('view');
  host.setStyleValue(node, 'animationName', 'none');
  assert.deepEqual(ids, [16, 16, 16, 16]);
  for (const id of [...ids, 42]) {
    assert.throws(() => host.setStyleValue(node, 'animationName', id), /Web animationName.*native keyframe IDs.*use motion/);
    assert.equal(node.style.animationName, 'none');
  }
  host.dispose();
});

test('Web stylesheet maps container queries, sticky, z-index, field sizing and overflow anchoring from the same records', () => {
  const theme=parseTheme('export default { containers: { md: 420, card: 300 } };\n');
  assert.deepEqual([...theme.containers],[['md',420],['card',300]]);
  for(const bad of ['{ containers: { md: -1 } }','{ containers: [] }','{ containers: { "max-x": 3 } }','{ containers: { container: 3 } }'])
    assert.throws(()=>parseTheme('export default '+bad+';\n'),e=>e instanceof ThemeError&&/containers/.test(e.message),bad);
  assert.throws(()=>parseTheme('export default { containers: {'+Array.from({length:19},(_,i)=>'c'+i+': '+i).join(', ')+'} };\n'),/at most 31/);
  const ctx=createContext(theme);
  collect(ctx, 'import {View} from "@lapisui/core";const v=<View class={["@container sticky top-0 z-10 field-sizing-content overflow-anchor-end @md:flex-row @max-card:p-1", "-z-[3]"]}/>;', 'web.tsx');
  const css=ctx.cssModule();
  assert.match(css,/\.l[0-9a-z]+\{container-type:inline-size\}/);
  assert.match(css,/\.l[0-9a-z]+\{position:sticky\}/);
  assert.match(css,/\.l[0-9a-z]+\{z-index:10\}/);
  assert.match(css,/z-index:-3/);
  assert.match(css,/field-sizing:content/);
  assert.match(css,/overflow-anchor:auto/);
  assert.match(css,/@container \(min-width: 420px\)\{[^{}]*\{flex-direction:row\}\}/);
  assert.match(css,/@container \(width < 300px\)\{[^{}]*\{padding-top:/);
  assert.throws(()=>transform({text:'import {View} from "@lapisui/core";const v=<View class="z-15"/>;', file:'bad.tsx'}),TransformError);
});

test('the theme focusRing color registers the default focus ring color; without it nothing is emitted', () => {
  const source = 'import {View} from "@lapisui/core"; const element=<View class="p-2"/>;';
  const plain = createContext();
  collect(plain, source, 'a.tsx');
  assert.doesNotMatch(nativeModule(plain), /registerFocusRing/);
  const themedText = 'export default { colors: { focusRing: { light: "#ff0000", dark: "#00ff00" } } };';
  const themed = createContext(parseTheme(themedText));
  collect(themed, source, 'a.tsx');
  assert.match(nativeModule(themed, { theme: themedText }), /registerFocusRing\(4278190335, 16711935\);/);
  const singleText = 'export default { colors: { focusRing: "#0000ff" } };';
  const single = createContext(parseTheme(singleText));
  collect(single, source, 'a.tsx');
  assert.match(nativeModule(single, { theme: singleText }), /registerFocusRing\(65535, 65535\);/);
});
