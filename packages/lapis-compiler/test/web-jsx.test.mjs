import test from 'node:test';
import assert from 'node:assert/strict';
import { webComponent } from './support/jsx.mjs';
import lapis from '../dist/lapis-compiler/src/vite.js';
import { jsx } from '../../lapis/dist/jsx-runtime.js';
import { jsxDEV } from '../../lapis/dist/jsx-dev-runtime.js';
import { Text, For, Show, Else } from '../../lapis/dist/index.js';
import { signal } from '../../lapis/dist/signals/core.js';
import { renderTest } from '../../lapis/dist/testing.js';

test('Vite keeps text and props reactive and evaluates each spread once', async () => {
  const runtime = new URL('../../lapis/dist/jsx-runtime.js', import.meta.url).href;
  const compilerRuntime = new URL('../../lapis/dist/compiler-runtime-web.js', import.meta.url).href;
  const plugin = lapis({runtime, compilerRuntime});
  const {code} = plugin.transform(`
    export const view = (Text, sig, attrs) => <Text {...attrs()} id={sig.value}>{sig.value}</Text>;
    export const rows = (For, Text, list, by) => <For each={list.value} by={by}>{item => <Text>{item.value}</Text>}</For>;
  `, 'demo.tsx');
  const {view, rows} = await import('data:text/javascript,' + encodeURIComponent(code));
  const sig = signal('before');
  let reads = 0;
  const app = renderTest(() => view(Text, sig, () => { reads++; return {id:'old'}; }));
  assert.equal(app.find('text', {id:'before'}).text, 'before');
  sig.value = 'after';
  assert.equal(app.find('text', {id:'after'}).text, 'after');
  assert.equal(reads, 1);
  const list = signal(['a','b']);
  let keys = 0;
  const table = renderTest(() => rows(For, Text, list, item => { keys++; return item; }));
  assert.equal(table.find('text', {text:'a'}).text, 'a');
  assert.ok(keys >= 2);
});

test('Vite forwards a render prop lazily to Show and keeps ordinary component children reactive', async () => {
  const create = await webComponent(`
    export default (Show, Else, Text) => ({
      view: p => <Show {...p.attrs()} when={p.row.value}>{p.children}<Else {...p.fallback()}/></Show>,
      forward: (C, p) => <C>{p.children}</C>,
      render: item => <Text>{item.value}</Text>
    });
  `);
  const {view, forward, render} = create(Show, Else, Text);
  const row = signal('first');
  const order = [];
  const child = view({row, attrs() { order.push('props'); return {}; }, fallback() { order.push('else'); return {children: 'empty'}; },
    get children() { order.push('render'); return render; }});
  assert.deepEqual(order, ['props', 'else']);
  const app = renderTest(() => child);
  assert.equal(app.find('text').text, 'first');
  row.value = 'next';
  assert.equal(app.find('text').text, 'next');
  assert.deepEqual(order, ['props', 'else', 'render']);
  app.dispose();

  assert.equal(forward(Show, {children: render}).props.children, render);
  let calls = 0;
  const label = renderTest(() => forward(p => Text(p), {get children() { calls++; return row.value; }}));
  assert.equal(label.find('text').text, 'next');
  row.value = 'last';
  assert.equal(label.find('text').text, 'last');
  assert.equal(calls, 2);
  label.dispose();
});

test('automatic JSX and JSXDEV pass a For by function without reading getters at creation', () => {
  for (const factory of [jsx, jsxDEV]) {
    let reads = 0, keys = 0;
    const child = factory(For, {get each() { reads++; return ['row']; }, by: item => { keys++; return item; }, children: item => Text({children:item.value})},
      undefined, ...(factory === jsxDEV ? [true, {}, null] : []));
    assert.equal(reads, 0);
    const app = renderTest(() => child);
    assert.equal(app.find('text').text, 'row');
    assert.ok(keys > 0);
  }
});

test('a raw JSX value is a snapshot and invalid literal classes fail at the source', () => {
  const sig = signal('before');
  const snapshot = jsx(Text, {children: sig.value});
  const app = renderTest(() => snapshot);
  sig.value = 'after';
  assert.equal(app.find('text').text, 'before');
  const plugin = lapis({theme: false});
  const hook = {error(message) { throw Error(message); }};
  assert.throws(() => plugin.transform.call(hook, 'const x = <Text class="p-2 p-4"/>;', 'bad.tsx'),
    /bad\.tsx:1:17:.*p-2.*p-4/);
});

test('dynamic props read the enclosing arguments, receiver and constructor lazily', async () => {
  const view = await webComponent(`
    const View = "view";
    export default function render() {
      return <View id={arguments[0]} title={this.title} target={new.target?.name}
        nested={(() => this.title + arguments[0])()}
        own={function () { return this.value + arguments[0]; }.call({value: "own"}, "!")}/>;
    }
  `);
  let reads = 0;
  const receiver = {get title() { return ++reads; }};
  const {props} = view.call(receiver, 'first');
  assert.equal(reads, 0);
  assert.equal(props.id, 'first');
  assert.equal(props.title, 1);
  assert.equal(props.nested, '2first');
  assert.equal(props.own, 'own!');
  assert.equal(props.target, undefined);
  const constructed = new view('second');
  assert.equal(constructed.props.target, 'render');
  assert.equal(constructed.props.id, 'second');
  assert.equal(props.id, 'first');
});

test('dynamic props keep super and per-iteration bindings in nested JSX', async () => {
  const List = await webComponent(`
    const View = "view";
    class Base { get prefix() { return this.name; } }
    export default class List extends Base {
      name = "row";
      render() {
        return [1, 2].map(i => <View child={true && <View id={super.prefix + i + arguments[0]}/>}/>);
      }
    }
  `);
  assert.deepEqual(new List().render('!').map(v => v.props.child.props.id), ['row1!', 'row2!']);
});

test('capturing a prop keeps awaited spreads and keys in evaluation order', async () => {
  const view = await webComponent(`
    const View = "view";
    export default async function render(attrs, key) {
      return <View {...await attrs()} id={this.id} key={await key()}/>;
    }
  `);
  const order = [];
  const {props} = await view.call({id: 'outer'},
    () => ({get id() { order.push('spread'); return 'inner'; }}),
    () => { order.push('key'); return 1; });
  assert.deepEqual(order, ['spread', 'key']);
  assert.equal(props.id, 'outer');
  assert.equal(props.key, 1);
  const spread = await webComponent('export default (C,a,b) => <C {...a} {...b}/>;');
  let reads = 0;
  const merged = spread(() => null, {key: 0}, {get key() { return ++reads; }});
  assert.equal(merged.props.key, 1);
  assert.equal(reads, 1);
});

test('a spread stays live; a lapis built-in takes only its own props (hostProps), a component merges (mergeProps)', async () => {
  const { transform } = await import('../dist/lapis-compiler/src/transform.js');
  const { code } = transform({ file: 'part.tsx', text: `
    import { View as B } from "@lapisui/core";
    export const a = (p, C) => <B {...p} id={p.id ?? "tab"}/>;
    export const b = (p, C) => <C {...p} id="x"/>;
    export const c = (p, C) => <C {...p}/>;
    export const d = (C) => <C {...{ id: "lit" }}/>;
  ` });
  assert.match(code, /import \{ mergeProps as _mergeProps_\d+, hostProps as _hostProps_\d+ \} from "@lapisui\/core\/compiler-runtime";/);
  assert.match(code, /jsx\(B, _hostProps_\d+\("view", p, \{ get "id"\(\) \{ return p\.id \?\? "tab"; \} \}\)\)/);
  assert.match(code, /jsx\(C, _mergeProps_\d+\(p, \{ "id": "x" \}\)\)/);
  assert.match(code, /jsx\(C, _mergeProps_\d+\(p\)\)/, 'a lone non-literal spread on a component merges safely for nullish inputs');
  assert.match(code, /jsx\(C, \{ id: "lit" \}\)/, 'a lone syntactic object literal spread passes directly');
  const lone = await webComponent('export default (C, p) => <C {...p}/>;');
  let evals = 0;
  assert.equal(renderTest(() => lone(p => Text({ children: p.title ?? '-' }), undefined)).find('text').text, '-');
  assert.equal(renderTest(() => lone(p => Text({ children: p.title ?? '-' }), null)).find('text').text, '-');
  assert.equal(renderTest(() => lone(p => Text({ children: p.title ?? '-' }), (() => { evals++; return { title: 'ok' }; })())).find('text').text, 'ok');
  assert.equal(evals, 1);
  const view = await webComponent(`
    const View = "view";
    export default function render(p) { return <View {...p} id={p.id + "!"}/>; }
  `);
  let reads = 0;
  const { props } = view({ get id() { reads++; return 'live'; } });
  assert.equal(reads, 0, 'the spread is not snapshotted');
  assert.equal(props.id, 'live!');
  // also when static and reactive children stand side by side (the eager ones are captured before the call)
  const card = await webComponent('export default (C, rest, count) => <C {...rest}>n: {count.value}</C>;');
  let title = 'first';
  const made = card(p => p, { get title() { return title; } }, { value: 1 });
  const read = made.props ?? made;
  title = 'second';
  assert.equal(read.title, 'second');
});

test('Web transform auto-lowers dynamic a11y({...}) properties to getters and warns on effect/onMount returned cleanup', async () => {
  const { transform } = await import('../dist/lapis-compiler/src/transform.js');
  const { code, warnings } = transform({ file: 'dx.tsx', text: `
    import { View, a11y, onMount } from "@lapisui/core";
    import { signal, effect } from "@lapisui/core/signals";
    const on = signal(false);
    effect(() => () => {});
    onMount(() => { return () => {}; });
    effect(() => { if (!on.value) return; });
    export const App = () => <View role="region" aria-label="Main" use={[a11y({ role: "switch", checked: on.value })]} />;
  ` });
  assert.match(code, /get checked\(\) \{ return on\.value; \}/);
  assert.match(code, /role: "switch"/);
  assert.equal(warnings.length, 2);
  assert.equal(warnings[0].code, 'TSS0018');
  assert.match(warnings[0].message, /'effect\(\.\.\.\)' ignores its callback's return value/);
  assert.match(warnings[1].message, /'onMount\(\.\.\.\)' ignores its callback's return value/);
});

test('destructured prop reads respect statement boundaries and unbraced branches without semicolons', async () => {
  const view = await webComponent(`
    const View = "view"
    export default function render({open, label = "x", flag, f, calls}) {
      const a = f
      open()
      calls.push("expression")
      open()
      label.trim() === "x" && calls.push("default")
      if (flag) open()
      calls.push("after if")
      if (flag) a()
      else open()
      switch (flag) {
        case false:
          calls.push("case")
          open()
      }
      return <View/>
    }
  `);
  const calls = [];
  view({open: (...args) => calls.push(args), flag: false, f: () => assert.fail('f was called'), calls});
  assert.deepEqual(calls, [[], 'expression', [], 'default', 'after if', [], 'case', []]);
});

test('explicit undefined after spread overrides base prop on Web, and nullish spread is safe', async () => {
  const mod = await webComponent(`
    export default (C, base, next, nullable) => ({
      overridden: <C {...base} label={next} />,
      alone: <C {...nullable} />,
    });
  `);
  const C = ({ label = 'fallback' }) => label;
  const { overridden, alone } = mod(C, { label: 'A' }, undefined, undefined);
  assert.equal(overridden.materialize(), 'fallback');
  assert.equal(alone.materialize(), 'fallback');
});

test('shadowed local bindings are not mis-expanded as Lapis macros', async () => {
  const { transform } = await import('../dist/lapis-compiler/src/transform.js');
  const { code, warnings } = transform({ file: 'shadow.tsx', text: `
    import { View, Show, Switch, Else, variants, a11y, onMount } from "@lapisui/core";
    import { effect } from "@lapisui/core/signals";
    export function run(variants: (n: number) => number, a11y: (x: { v: number }) => unknown, effect: (cb: () => () => void) => void, onMount: (cb: () => number) => number) {
      effect(() => () => {});
      const n = onMount(() => 1);
      return [variants(3), a11y({ v: variants(n) })];
    }
    export function renderShadow(Show: (p: { fallback: number; children?: unknown }) => unknown, Switch: (p: { children?: unknown }) => unknown, Else: () => unknown, View: (p: { extra: number }) => unknown, bag: { extra: number }) {
      return <Switch>plain<Show fallback={1}><Else /></Show><View {...bag} /></Switch>;
    }
  ` });
  assert.equal(warnings.length, 0, 'shadowed effect/onMount must not emit TSS0018');
  assert.doesNotMatch(code, /recipeFromJSON/, 'shadowed variants must not compile as a recipe');
  assert.doesNotMatch(code, /get v\(\)/, 'shadowed a11y must not rewrite properties into getters');
  assert.doesNotMatch(code, /hostProps/, 'shadowed View must merge as a user component, not built-in hostProps');
});

test('await and yield in JSX attributes, children, and a11y are evaluated in enclosing async/generator scope', async () => {
  const runtime = new URL('../../lapis/dist/jsx-runtime.js', import.meta.url).href;
  const compilerRuntime = new URL('../../lapis/dist/compiler-runtime-web.js', import.meta.url).href;
  const lapisEntry = new URL('../../lapis/dist/index.js', import.meta.url).href;
  const plugin = lapis({ runtime, compilerRuntime });
  const { code } = plugin.transform(`
    import { a11y } from "@lapisui/core";
    const View = "view";
    export default {
      async loadPage(load, flag) {
        return <View id={await load("id")} title={flag ? await load("t") : "skip"} use={[a11y({ label: await load("a11y") })]}>{await load("child")}</View>;
      },
      *genView() {
        return <View id={yield "step1"}>{yield "step2"}</View>;
      },
    };
  `, 'suspend.tsx');
  assert.doesNotMatch(code, /get label\(\)/, 'await inside a11y must not be wrapped in a sync getter');
  const resolved = code.replace('from "@lapisui/core"', `from ${JSON.stringify(lapisEntry)}`);
  const fn = (await import('data:text/javascript,' + encodeURIComponent(resolved))).default;
  const calls = [];
  const view = await fn.loadPage(async (k) => { calls.push(k); return 'v:' + k; }, false);
  assert.deepEqual(calls, ['id', 'a11y', 'child'], 'short-circuit false branch must not call load("t")');
  assert.equal(view.props.id, 'v:id');
  assert.equal(view.props.title, 'skip');
  assert.equal(view.props.children, 'v:child');

  const it = fn.genView();
  assert.equal(it.next().value, 'step1');
  assert.equal(it.next('G1').value, 'step2');
  const genOut = it.next('G2').value;
  assert.equal(genOut.props.id, 'G1');
  assert.equal(genOut.props.children, 'G2');
});
