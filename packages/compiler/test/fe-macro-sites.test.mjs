// `mayHoldMacroSites` (driver/workers/fe-pool.ts sends a module to the MacroWorker only when it says yes) recognises a
// namespace import of a macro module in the form real checker emits it: IMP_NAMESPACE with an empty declPath.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeDefKey, makeModuleKey } from '../src/hir/ids.ts';
import { BIND_IMPORT, DECL_FUNC, IMP_FUNC, IMP_NAMESPACE, IMP_TYPE, IMP_VALUE, WorkSeg } from '../src/hir/tree/segment.ts';
import { BOP_ADD, BOP_MUL, HK_CALL_DIRECT, TK_CALL, UOP_NEG } from '../src/hir/schema.ts';
import { TY_NUMBER, TY_STRING, TypeTable } from '../src/hir/types/types.ts';
import { forEachChild } from '../src/hir/tree/ops.ts';
import { mayHoldMacroSites, runT2Macro } from '../src/fe/passes/t2/t2-macro.ts';
import { assembleProgramIndex } from '../src/fe/assemble/program.ts';
import { sealTir, tirFixture } from './fixtures/hir.mjs';
import { createTypedMacroRunner } from './support/typed-macro-runner.mjs';
import { compileSource } from './support/front-end.mjs';

const APP = makeModuleKey('app', 'src/main.ts');
const MACRO = makeModuleKey('my-macro', 'src/index.ts');
const OTHER = makeModuleKey('other', 'src/index.ts');
const registry = new Set([makeDefKey(MACRO, 'derive')]);

function appImporting(target, declPath, kind) {
  const w = WorkSeg.createEmpty(APP, 'tir');
  w.hasMacroCalls = false;
  w.addImport(target, declPath, kind);
  return w;
}

const FACADE = makeModuleKey('app', 'src/facade.ts');
/** Whether `app` is sent to the MacroWorker, in a program that also holds the macro's module and a local module that re-exports from it. */
function sent(app, reexport) {
  const macro = tirFixture(MACRO), facade = tirFixture(FACADE);
  const fn = macro.tt.internFunc([{ params: [], returnType: macro.num }]);
  for (const name of ['derive', 'helper']) macro.work.addExport(name, macro.work.addDecl(name, name, DECL_FUNC, fn));
  facade.work.addExport('again', facade.work.addImport(MACRO, reexport, IMP_FUNC, facade.tt.internFunc([{ params: [], returnType: facade.num }])));
  const seg = sealTir(app, new TypeTable());
  return mayHoldMacroSites(seg, registry, assembleProgramIndex([seg, sealTir(macro.work, macro.tt), sealTir(facade.work, facade.tt)]));
}

test('`import * as M from "my-macro"` (IMP_NAMESPACE, declPath "") reaches the MacroWorker', () => {
  assert.equal(sent(appImporting(MACRO, '', IMP_NAMESPACE), 'derive'), true);
});

test('a namespace import of a package without triggers, or a plain import, does not', () => {
  assert.equal(sent(appImporting(OTHER, '', IMP_NAMESPACE), 'derive'), false);
  assert.equal(sent(appImporting(MACRO, 'helper', IMP_VALUE), 'derive'), false);
});

test('a macro re-exported by a local module does too, by name and through its namespace', () => {
  assert.equal(sent(appImporting(FACADE, '', IMP_NAMESPACE), 'derive'), true);
  assert.equal(sent(appImporting(FACADE, 'again', IMP_FUNC), 'derive'), true);
  assert.equal(sent(appImporting(FACADE, '', IMP_NAMESPACE), 'helper'), false);
});

// `a()` runs `edit(ctx, call)`, where call("b") builds a call of macro b; each b becomes the number 1.
function expandAround(edit) {
  const { work, tt, num, tb } = tirFixture(APP);
  work.hasMacroCalls = true;
  const fn = tt.internFunc([{ params: [], returnType: num }]);
  const binds = Object.fromEntries(['a', 'b'].map((name) => [name, work.addBind(name, fn, BIND_IMPORT, work.addImport(MACRO, name, IMP_FUNC, fn))]));
  const site = tb.call(num, tb.ident(fn, binds.a), []);
  const stmt = tb.exprStmt(site);
  work.addRoot(stmt);
  const program = assembleProgramIndex([sealTir(work, tt)]);
  const runs = [];
  const macros = createTypedMacroRunner({
    [makeDefKey(MACRO, 'a')]: (ctx) => {
      runs.push('a');
      edit(ctx, stmt, (name) => ctx.editor.call(num, ctx.editor.ident(fn, binds[name]), []));
    },
    [makeDefKey(MACRO, 'b')]: (ctx) => {
      runs.push('b');
      ctx.editor.replaceSiteWith(ctx.editor.litNum(num, 1));
    },
  });
  const result = runT2Macro({ work, typeTable: tt, program, macros, macroRegistry: new Set(['a', 'b'].map((name) => makeDefKey(MACRO, name))) });
  let calls = 0;
  const visit = (id) => { if (work.is(id, TK_CALL)) calls++; forEachChild(work, id, visit); };
  for (let i = 0; i < work.rootCount(); i++) visit(work.rootAt(i));
  return { runs, result, calls };
}

test('a macro that keeps its own call and puts a new one around it runs once, and so does the new one', () => {
  const { runs, result, calls } = expandAround((ctx, stmt, call) => {
    ctx.editor.replaceNode(stmt, ctx.editor.block([ctx.editor.moveNode(stmt), ctx.editor.exprStmt(call('b'))]));
  });
  assert.equal(result.ok, true, JSON.stringify(result.rawDiagnostics));
  assert.deepEqual(runs, ['a', 'b']);
  assert.equal(calls, 1, 'only a() is left');
});

test('a new call that a module statement brings in is expanded', () => {
  const { runs, calls } = expandAround((ctx, _stmt, call) => ctx.editor.appendModuleStmt(ctx.editor.exprStmt(call('b'))));
  assert.deepEqual([runs, calls], [['a', 'b'], 1]);
});

test('a macro that edits nothing, or writes the same content again, ends the expansion', () => {
  assert.deepEqual(expandAround(() => {}).runs, ['a']);
  assert.deepEqual(expandAround((ctx) => ctx.editor.replaceNode(ctx.site, ctx.site)).runs, ['a']);
});

// F58: a macro may quote an operand the user narrowed; the checker may give that node its declared type, so only operands a macro wrote are judged.
test('F58: macros around operands the user narrowed (real checker)', async () => {
  const number = (ctx) => ctx.editor.internPrimitiveType(TY_NUMBER);
  const quoted = (ctx) => ctx.editor.moveNode(ctx.reader.readCallArgs(ctx.site)[0]);
  const one = (ctx) => ctx.editor.litNum(number(ctx), 1);
  const text = (ctx) => ctx.editor.litStr(ctx.editor.internPrimitiveType(TY_STRING), 'x');
  let runs = 0;
  const key = (name) => makeDefKey(makeModuleKey('demo', 'm.ts'), name);
  const edit = (build) => (ctx) => { runs++; ctx.editor.replaceNode(ctx.site, build(ctx)); };
  const macros = createTypedMacroRunner({
    [key('inc')]: edit((ctx) => ctx.editor.binary(number(ctx), BOP_ADD, quoted(ctx), one(ctx))),
    [key('neg')]: edit((ctx) => ctx.editor.unary(number(ctx), UOP_NEG, quoted(ctx))),
    [key('same')]: edit(quoted),
    [key('bad')]: edit((ctx) => ctx.editor.binary(number(ctx), BOP_MUL, quoted(ctx), text(ctx))),
  });
  const lib = ['inc', 'neg', 'same', 'bad'].map((name) => `export function ${name}(x: number): number { return x; }`).join('\n');
  const build = async (body) => {
    runs = 0;
    const result = await compileSource(`import { inc, neg, same, bad } from './m.js';
class Box { v: number | undefined = Number('4'); w: number | string = Number('5'); }
export function f(x: number | undefined, y: number | string, o: Box): number {
  const d: Record<string, number | string | undefined> = {}, k = 'q';
  d[k] = y;
  delete d[k];
  const gone = d[k];
  ${body}
}
export const all = [inc, neg, same, bad].length;
console.log(f(1, 2, new Box()));`, { macros, macroRegistry: macros.registeredMacros(), stdClosure: true }, { 'm.ts': lib })
      .then(() => 'ok', (e) => String(e).match(/"code":"(\w+)"/)?.[1] ?? String(e));
    return `${runs} ${result}`;
  };
  const places = {
    'x !== undefined': 'x', "typeof y === 'number'": 'y', 'o.v !== undefined': 'o.v', "typeof o.w === 'number'": 'o.w',
    // the checker types this read `unknown`: the key was deleted, then the value is tested (tests/trace/own/fuzz3-dict-delete-inline-narrow.ts)
    "typeof gone === 'number'": 'gone',
  };
  const results = {}, expected = {};
  for (const [test, operand] of Object.entries(places)) {
    for (const [use, want] of [['inc(#)', '1 ok'], ['neg(#)', '1 ok'], ['2 * same(#)', '1 ok'], ['bad(#)', '1 TSS0017']]) {
      const expr = use.replace('#', operand);
      results[expr] = await build(`if (${test}) return ${expr}; return 0;`);
      // `gone` after `delete d[k]` is typed `unknown` in TIR, so arithmetic claiming `number` rejects the moved `unknown` operand
      expected[expr] = (expr === '2 * same(gone)' || expr === 'inc(gone)') ? '1 TSS0017' : want;
    }
  }
  assert.deepEqual(results, expected);
});

// A DefKey names a declaration, the import row a source writes names a public export: `export { shown as pick }` beside another
// `pick` gives both the text `demo:lib.ts#pick`.
test('a declaration a macro imports is not mistaken for a public export of the same name (real checker)', async () => {
  const key = (file, name) => makeDefKey(makeModuleKey('demo', file), name);
  let binds, read;
  const macros = createTypedMacroRunner({
    [key('m.ts', 'expand')]: (ctx) => {
      binds = [ctx.editor.importValue(key('lib.ts', 'pick')), ctx.editor.importValue(key('lib.ts', 'pick'))];
      const targetOf = (bind) => ctx.reader.resolveTargetDef(ctx.editor.ident(ctx.reader.getBind(bind).typeId, bind));
      for (let i = 1; i < ctx.reader.bindCount(); i++) if (ctx.reader.getBind(i).name === 'pick' && i !== binds[0]) read = [targetOf(i), targetOf(binds[0])];
      ctx.editor.replaceSiteWith(ctx.editor.callDef(key('lib.ts', 'pick'), []));
    },
  });
  const out = await compileSource(`import { pick } from './lib.js';
import { expand } from './m.js';
console.log(pick(), expand());`, { macros, macroRegistry: macros.registeredMacros(), stdClosure: true }, {
    'lib.ts': `function pick(): string { return 'declared'; }
function shown(): string { return 'exported'; }
export { shown as pick, pick as other };`,
    'm.ts': `export function expand(): string { return ''; }`,
  });
  assert.equal(binds[0], binds[1], 'importing it again gives the same binding');
  assert.deepEqual(read, [key('lib.ts', 'shown'), key('lib.ts', 'pick')], 'what the source imported, what the macro imported');
  const seg = out.hirModules.get(makeModuleKey('demo', 'main.ts'));
  const called = [];
  for (let i = 1; i < seg.nodeCount; i++) {
    if (seg.kindOf(i) !== HK_CALL_DIRECT) continue;
    const def = seg.resolveDefKey(seg.slotA(i));
    if (def.startsWith("demo:lib.ts#")) called.push(def);
  }
  assert.deepEqual(called.sort(), [key('lib.ts', 'pick'), key('lib.ts', 'shown')]);
});

// only what the source evaluates before this module may be called from it. `rows` are the program's import rows: [from, to, kind].
function importsLater(rows, reexport = false) {
  const API = makeModuleKey('pkg', 'api.ts'), LATER = makeModuleKey('pkg', 'later.ts'), SIBLING = makeModuleKey('app', 'src/sibling.ts');
  const mods = new Map([APP, API, LATER, SIBLING].map((mod) => [mod, tirFixture(mod)]));
  const fnIn = ({ tt, num }) => tt.internFunc([{ params: [], returnType: num }]);
  for (const [mod, name] of [[API, 'mark'], [LATER, 'read']]) {
    const m = mods.get(mod);
    m.work.addExport(name, m.work.addDecl(name, name, DECL_FUNC, fnIn(m)));
  }
  const at = { app: APP, api: API, later: LATER, sibling: SIBLING };
  for (const [from, to, kind] of rows) {
    const m = mods.get(at[from]);
    m.work.addImport(at[to], 'read', kind, fnIn(m));
  }
  const api = mods.get(API), app = mods.get(APP), fn = fnIn(app);
  if (reexport) api.work.addExport('again', api.work.addImport(LATER, 'read', IMP_FUNC, fnIn(api)));
  const bind = app.work.addBind('mark', fn, BIND_IMPORT, app.work.addImport(API, 'mark', IMP_FUNC, fn));
  app.work.hasMacroCalls = true;
  app.work.addRoot(app.tb.exprStmt(app.tb.call(app.num, app.tb.ident(fn, bind), [])));
  const trigger = makeDefKey(API, 'mark');
  const result = runT2Macro({
    work: app.work, typeTable: app.tt, macroRegistry: new Set([trigger]),
    program: assembleProgramIndex([...mods.values()].map((m) => sealTir(m.work, m.tt))),
    macros: createTypedMacroRunner({ [trigger]: (ctx) => ctx.editor.replaceSiteWith(ctx.editor.callDef(makeDefKey(LATER, 'read'), [])) }),
  });
  return result.ok ? 'ok' : result.rawDiagnostics.map((d) => d.code).join();
}

test('a macro calls only into modules the source evaluates before this one', () => {
  assert.equal(importsLater([]), 'TSS0015', 'another module of an imported package');
  assert.equal(importsLater([['sibling', 'later', IMP_FUNC]]), 'TSS0015', 'only an unrelated module imports it');
  assert.equal(importsLater([['app', 'later', IMP_TYPE]]), 'TSS0015', 'its own type import is erased');
  assert.equal(importsLater([['api', 'later', IMP_TYPE]]), 'TSS0015', 'so is one on the way');
  assert.equal(importsLater([['app', 'later', IMP_FUNC]]), 'ok');
  assert.equal(importsLater([['api', 'later', IMP_FUNC]]), 'ok');
  assert.equal(importsLater([], true), 'ok', 'a re-export evaluates it too');
});

/** Compiles `main` (what `m.ts` and `lib.ts` export is imported) with macros on functions of m.ts; the error codes, or 'ok'. */
let compiled = 0;
async function withMacros(handlers, mod, main, lib = 'export {};') {
  main += `\nexport const run_ = ${++compiled};`; // the compile cache does not know the handlers
  const macros = createTypedMacroRunner(Object.fromEntries(Object.entries(handlers).map(([name, run]) => [makeDefKey(makeModuleKey('demo', 'm.ts'), name), run])));
  return compileSource(main, { macros, macroRegistry: macros.registeredMacros(), stdClosure: true }, { 'm.ts': mod, 'lib.ts': lib }, undefined, ['esnext', 'lith.web', 'lith'])
    .then(() => 'ok', (e) => [...new Set([...String(e).matchAll(/"code":"(\w+)"/g)].map((m) => m[1]))].join() || String(e));
}

test('a tag macro that leaves its template alone does not hide the macros in it (real checker)', async () => {
  const number = (ctx) => ctx.editor.internPrimitiveType(TY_NUMBER);
  const run = async (body) => {
    const runs = [];
    const result = await withMacros({
      tag: () => { runs.push('tag'); },
      drop: (ctx) => { runs.push('drop'); ctx.editor.replaceSiteWith(ctx.editor.litNum(number(ctx), 7)); },
      mark: (ctx) => { runs.push('mark'); ctx.editor.replaceSiteWith(ctx.editor.litNum(number(ctx), 42)); },
    }, `export function mark(): number { return 0; }
export function tag(_s: TemplateStringsArray, v: number): number { return v; }
export function drop(_s: TemplateStringsArray, v: number): number { return v; }`, `import { mark, tag, drop } from './m.js';
export const all = [mark, tag, drop].length;
${body}`);
    return `${runs.join(' ')} ${result}`;
  };
  assert.equal(await run('console.log(tag`${mark()}`);'), 'tag mark ok');
  assert.equal(await run('mark(); console.log(tag`${mark()}`);'), 'mark tag mark ok');
  assert.equal(await run('console.log(tag`${tag`${mark()}`}`);'), 'tag tag mark ok');
  assert.equal(await run('console.log(drop`${mark()}`);'), 'drop ok', 'a replaced template takes its macros with it');
  // opening a template is not an expansion: the depth limit (16) counts expansions
  const deep = 20;
  assert.equal(await run(`console.log(${'tag`${'.repeat(deep)}mark()${'}`'.repeat(deep)});`), `${'tag '.repeat(deep)}mark ok`);
});

test('a macro call with a wrong number of type arguments is judged (real checker)', async () => {
  const call = (name, count) => (ctx) => {
    const num = ctx.editor.internPrimitiveType(TY_NUMBER), str = ctx.editor.internPrimitiveType(TY_STRING);
    const args = name === 'id' ? [ctx.editor.litStr(str, 'oops')] : [];
    ctx.editor.replaceSiteWith(ctx.editor.callDef(makeDefKey(makeModuleKey('demo', 'lib.ts'), name), args, Array(count).fill(num), num));
  };
  const lib = `export function id<T extends number>(x: T): T { return x; }
export function two<A, B>(): number { return 1; }
export function dflt<A, B = string>(): number { return 1; }`;
  const main = `import { id, two, dflt } from './lib.js';
import { mark } from './m.js';
console.log(id(1), two<number, number>(), dflt<number>(), mark());`;
  const results = {};
  for (const [name, count] of [['id', 1], ['id', 2], ['two', 1], ['two', 2], ['two', 3], ['dflt', 1], ['dflt', 2], ['dflt', 3]]) {
    results[name + count] = await withMacros({ mark: call(name, count) }, 'export function mark(): number { return 0; }', main, lib);
  }
  assert.deepEqual(results, { id1: 'TSS0017', id2: 'TSS0017', two1: 'TSS0017', two2: 'ok', two3: 'TSS0017', dflt1: 'ok', dflt2: 'ok', dflt3: 'TSS0017' });
});

test('a macro reads only the parameters its site can see (real checker)', async () => {
  const mark = (ctx) => {
    for (let i = 1; i < ctx.reader.bindCount(); i++) {
      if (ctx.reader.getBind(i).name === 'wanted') return ctx.editor.replaceSiteWith(ctx.editor.ident(ctx.editor.internPrimitiveType(TY_NUMBER), i));
    }
    throw new Error('no such parameter');
  };
  const run = (body) => withMacros({ mark }, 'export function mark(): number { return 0; }', `import { mark } from './m.js';\n${body}`);
  assert.equal(await run('function f(wanted: number) { return wanted; }\nfunction g() { return mark(); }\nconsole.log(f(5), g());'), 'TSS0015', 'a sibling');
  assert.equal(await run('const f = (wanted: number) => wanted;\nclass C { m() { return mark(); } }\nconsole.log(f(5), new C().m());'), 'TSS0015', 'an arrow, from a method');
  assert.equal(await run('function f(wanted: number) { return wanted; }\nconsole.log(f(5), mark());'), 'TSS0015', 'the module');
  assert.equal(await run('function f(wanted: number) { return (() => mark())(); }\nconsole.log(f(5));'), 'ok', 'an inner function');
  assert.equal(await run('function f(wanted: number) { const g = (wanted: string) => mark() + wanted.length; return g("a"); }\nconsole.log(f(5));'), 'ok', 'a shadowed one is still in scope');
  assert.equal(await run('function f(wanted: number, y: number = mark()) { return wanted + y; }\nconsole.log(f(5));'), 'ok', 'a default');
  assert.equal(await run('class C { n = 0; constructor(wanted: number) { this.n = mark(); } set v(x: number) { this.n = x; } }\nconsole.log(new C(5).n);'), 'ok', 'a constructor');
  assert.equal(await run('function f(wanted: number) { return { get v() { return mark(); } }; }\nconsole.log(f(5).v);'), 'ok', 'an accessor of a literal');
});

test('what a macro puts in a return is held to the value the function gives, not to its promise or generator (real checker)', async () => {
  const number = (ctx) => ctx.editor.litNum(ctx.editor.internPrimitiveType(TY_NUMBER), 42);
  const text = (ctx) => ctx.editor.litStr(ctx.editor.internPrimitiveType(TY_STRING), 'x');
  const quoted = (ctx) => ctx.editor.moveNode(ctx.reader.readCallArgs(ctx.site)[0]);
  const put = (build) => (ctx) => ctx.editor.replaceSiteWith(build(ctx));
  const run = (body) => withMacros({ mark: put(number), bad: put(text), later: put(number), same: put(quoted), like: put(quoted) }, `export function mark(): number { return 0; }
export function bad(): number { return 0; }
export function later(): Promise<number> { return Promise.resolve(0); }
export function same(p: Promise<number> | number): Promise<number> | number { return p; }
export function like(p: PromiseLike<number>): PromiseLike<number> { return p; }`, `import { mark, bad, later, same, like } from './m.js';
export const all = [mark, bad, later, same, like].length;
${body}`);
  const results = {}, expected = {
    'async function f(): Promise<number> { return mark(); } f();': 'ok',
    'const f = async (): Promise<number> => mark(); f();': 'ok',
    'class C { async m(): Promise<number> { return mark(); } } new C().m();': 'ok',
    'async function f(): Promise<number> { return same(Promise.resolve(1)); } f();': 'ok',
    'async function f(p: Promise<number> | number): Promise<number> { return same(p); } f(1);': 'ok',
    'async function f(p: PromiseLike<number>): Promise<number> { return like(p); } f(Promise.resolve(1));': 'ok',
    'async function f(): Promise<number> { return later(); } f();': 'ok',
    'async function f(): Promise<number> { return bad(); } f();': 'TSS0017',
    'const f = async (): Promise<number> => bad(); f();': 'TSS0017',
    'function f(): Promise<number> { return later(); } f();': 'TSS0017',
    'async function f(): Promise<number> { const g = (): Promise<number> => later(); return g(); } f();': 'TSS0017',
    'function* g(): Generator<number, number, void> { yield 1; return mark(); } g().next();': 'ok',
    'function* g(): Generator<number, number, void> { yield 1; return bad(); } g().next();': 'TSS0017',
    'async function* g(): AsyncGenerator<number, number, void> { yield 1; return mark(); } g().next();': 'ok',
  };
  for (const body of Object.keys(expected)) results[body] = await run(body);
  assert.deepEqual(results, expected);
});

test('a macro passes a derived class to a type parameter bound by its base (real checker)', async () => {
  const lib = `export class Base { n = 1; }
export class Far extends Base {}
export class Box<T> { v: T; constructor(v: T) { this.v = v; } }
export function accept<T extends Base>(v: T): number { return v.n; }
export function open<T extends Box<number>>(b: T): number { return b.v; }
export function plain(v: Base): number { return v.n; }`;
  const call = (name) => (ctx) => {
    const arg = ctx.reader.readCallArgs(ctx.site)[0];
    const type = ctx.types.typeOfNode(arg);
    ctx.editor.replaceSiteWith(ctx.editor.callDef(makeDefKey(makeModuleKey('demo', 'lib.ts'), name), [ctx.editor.moveNode(arg)], name === 'plain' ? [] : [type], ctx.editor.internPrimitiveType(TY_NUMBER)));
  };
  const run = (body) => withMacros({ accept_: call('accept'), open_: call('open'), plain_: call('plain') },
    ['accept_', 'open_', 'plain_'].map((name) => `export function ${name}(v: unknown): number { return 0; }`).join('\n'),
    `import { Base, Far, Box, accept, open, plain } from './lib.js';
import { accept_, open_, plain_ } from './m.js';
export const all = [accept(new Base()), open(new Box(1)), plain(new Far())].length;
class Derived extends Base {}
class NumBox extends Box<number> {}
class TextBox extends Box<string> {}
class Other { n = 1; }
console.log(${body});
export const more = [new Derived(), new Other(), new NumBox(1), new TextBox('')].length;`, lib);
  const results = {}, expected = {
    'accept_(new Derived())': 'ok', 'accept_(new Far())': 'ok', 'accept_(new Base())': 'ok', 'accept_(new Other())': 'TSS0017',
    'open_(new NumBox(1))': 'ok', "open_(new TextBox(''))": 'TSS0017', 'plain_(new Derived())': 'ok', 'plain_(new Other())': 'TSS0017',
  };
  for (const body of Object.keys(expected)) results[body] = await run(body);
  assert.deepEqual(results, expected);
});

test('serde specializes only the calls a macro left in the program (real checker)', async () => {
  const macros = createTypedMacroRunner({
    [makeDefKey(makeModuleKey('demo', 'm.ts'), 'drop')]: (ctx) => ctx.editor.replaceSiteWith(ctx.editor.litNum(ctx.editor.internPrimitiveType(TY_NUMBER), 1)),
    [makeDefKey(makeModuleKey('demo', 'm.ts'), 'keep')]: () => {},
    [makeDefKey(makeModuleKey('demo', 'm.ts'), 'move')]: (ctx) => ctx.editor.replaceSiteWith(ctx.editor.moveNode(ctx.reader.readCallArgs(ctx.site)[0])),
  });
  /** The readers made for main.ts, or the lines of its errors. */
  const run = async (...lines) => {
    try {
      const out = await compileSource(['import { json, decode } from "lith:serde"; import { drop, keep, move } from "./m.js"; export const all = [drop, keep, move].length;', ...lines, `export const run_ = ${++compiled};`].join('\n'),
        { macros, macroRegistry: macros.registeredMacros(), stdClosure: true },
        { 'm.ts': 'export function drop(x: unknown): number { return 0; }\nexport function keep(x: unknown): unknown { return x; }\nexport function move(x: unknown): unknown { return x; }' },
        undefined, ['esnext', 'lith.web', 'lith']);
      const seg = out.hirModules.get(makeModuleKey('demo', 'main.ts'));
      let readers = 0;
      for (let i = 0; i < seg.declCount; i++) if (seg.getDecl(i).name.startsWith('__decode$')) readers++;
      return readers;
    } catch (err) {
      return [...String(err).matchAll(/"line":(\d+)/g)].map((m) => Number(m[1])).join() || String(err);
    }
  };
  const bad = `decode<Map<number, string>>(json, '{}')`, good = `decode<{ x: number }>(json, '{"x":1}')`;
  assert.equal(await run(`console.log(drop(${bad}));`), 0);
  assert.equal(await run(`console.log(drop(() => ${bad}));`), 0);
  assert.equal(await run(`console.log(drop(${good}));`), 0, 'nothing is made for it either');
  assert.equal(await run(`console.log(keep(${bad}));`), '2');
  assert.equal(await run(`console.log(move(${bad}));`), '2');
  assert.equal(await run(`console.log(move(${good}), keep(${good}));`), 1);
  assert.equal(await run(`console.log(drop(${bad}));`, `console.log(${bad});`), '3', 'another one in the file is still an error');
});
