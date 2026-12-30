// @lith-internals
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync, mkdirSync, writeFileSync, symlinkSync, existsSync} from 'node:fs';
import {fileURLToPath, pathToFileURL} from 'node:url';
import * as ts from '../../../tools/lib/typescript.mjs';
import {transform, TransformError, isDynamic, jsxText} from '../dist/lapis-compiler/src/transform.js';
import {createContext, nativeModule} from './support/native-module.mjs';
import {assertTargetRejected} from './support/transform-options.mjs';
import {lapis, T, macro, contributions, commands} from './support/lapis-segment.mjs';

const { parse } = ts;
const dir=fileURLToPath(new URL('../../../out/compiler/test/',import.meta.url));
mkdirSync(dir+'/node_modules/@lapisui',{recursive:true});
if(!existsSync(dir+'/node_modules/@lapisui/core'))symlinkSync(fileURLToPath(new URL('../../lapis/',import.meta.url)),dir+'/node_modules/@lapisui/core','dir');
const runtime='@lapisui/core/jsx-runtime';
const signals='@lapisui/core/signals';
let serial=0;
async function execute(source) {
  const text="import { View, Text, Input, TextArea, Image, Icon, Scroll } from '@lapisui/core';\n"+source;
  const transformed=transform({file:'test.tsx',text,options:{runtime}});
  const code=ts.transpile(transformed.code,{target:ts.ScriptTarget.ES2022}).outputText;
  const file=dir+'/case'+(serial++)+'.mjs';
  writeFileSync(file,code);
  return import(pathToFileURL(file).href);
}

// Web emits JavaScript. TypeScript checks contextual types on the TSX input.
function checkTypes(name, text, exact=false) {
  const file=dir+'/'+name+'.tsx';
  const {code}=transform({file,text,options:{runtime}});
  assert.match(code,/\.jsx\(/);
  writeFileSync(file,text);
  const tsc=fileURLToPath(new URL('../../../node_modules/typescript7/bin/tsc',import.meta.url));
  return execFileSync(process.execPath,[tsc,'--ignoreConfig','--strict',...(exact?['--exactOptionalPropertyTypes']:[]),
    '--jsx','react-jsx','--jsxImportSource','@lapisui/core','--noEmit','--target','es2022','--module','nodenext',
    '--lib','es2023,esnext.disposable,esnext.decorators','--skipLibCheck',file],{encoding:'utf8'});
}

for(const name of ['components','decorators'])test('golden '+name+': identical output with default and explicit runtime',()=>{
 const text=readFileSync(new URL('./golden/'+name+'.input.tsx',import.meta.url),'utf8');
 const expected=readFileSync(new URL('./golden/'+name+'.expected.ts',import.meta.url),'utf8');
 const file=name+'.tsx';
 assert.equal(transform({file,text,options:{runtime}}).code,expected);
 assert.equal(transform({file,text}).code,expected);
 assertTargetRejected();
});
test('dynamic syntax stops at functions and JSX, covers calls/index/new/tagged/member; JSX whitespace',()=>{
 for(const [source,expected]of [['x',false],['x.y',true],['x[0]',true],['f()',true],['new X()',true],['tag`hi`',true],['()=>x.y',false],['function(){return f()}',false],['<Text>{a.b}</Text>',false]]){
  const sf=parse('a.tsx','const x='+source);assert.equal(isDynamic(sf.statements[0].declarationList.declarations[0].initializer),expected,source);
 }
 // entities as TypeScript decodes them (and the native front end with it), in text and in attribute strings
 assert.equal(jsxText('\n  a\t b &lt;&gt;&quot;&amp;&nbsp;\n c \n'),'a  b <>"&\u00a0 c');
 assert.equal(jsxText('&copy; &#39;&apos;&#x1F600; &nope; &amp;lt; a&b;'),"\u00a9 ''\u{1f600} &nope; &lt; a&b;");
 assert.match(transform({file:'e.tsx',text:'const v=<div title="A &amp; B" alt="&hellip;"/>'}).code,/"title": "A & B", "alt": "\u2026"/);
});
test('destructuring defaults stay live, aliases/shorthands/shadowing, events are not getters',async()=>{
 const ui=fileURLToPath(new URL('../../lapis/dist/testing.js',import.meta.url));
 const module=await execute(`import {signal} from ${JSON.stringify(signals)};import {renderTest} from ${JSON.stringify(ui)};
 export const value=signal(undefined); export let saved=0;
 function Button(props:{title?:string;onClick:()=>void}) {
   const {onClick}=props;
   function title({title: label='fallback'}) {
     const object={label}; const shadow=(label:string)=>label;
     if(shadow('local')!=='local')throw Error('shadow');
     if(object.label!==label)throw Error('alias');
     return object.label;
   }
   return <View onClick={onClick}>{title(props)}</View>;
 }
 export const app=renderTest(()=><Button title={value.value} onClick={()=>saved++}/>);`);
 assert.equal(module.app.find('view').text,'fallback');module.value.value='new';assert.equal(module.app.find('view').text,'new');module.app.find('view').click();assert.equal(module.saved,1);module.app.dispose();
 const code=transform({text:"import { View } from '@lapisui/core'; const App=()=> <View onClick={()=>props.click()} ref={box} id=\"x\"/>",file:'a.tsx'}).code;
 assert.match(code,/"onClick": \(\) => props\.click\(\)/);assert.doesNotMatch(code,/get "onClick"/);assert.match(code,/props\.click/);
 const dynamic=await execute(`export const props={click:()=>1}; export const button=<View onClick={props.click}/>;`);
 assert.equal(dynamic.button.props.onClick,dynamic.props.click);
 dynamic.props.click=()=>2;
 assert.equal(dynamic.button.props.onClick,dynamic.props.click);
});
test('decorators preserve independent instances, computed caching, this, return, batching and async boundary',async()=>{
 const module=await execute(`import {tracked,cached,batched} from '@lapisui/core/signals';import {effect} from ${JSON.stringify(signals)};
 export let evaluations=0; export const seen:number[]=[];
 export class Counter { @tracked accessor n=0; @cached get twice(){evaluations++;return this.n*2;} @batched add(x:number){this.n++;this.n+=x;return this.twice;} @batched async later(){this.n++;await Promise.resolve();this.n++;} }
 export const a=new Counter(),b=new Counter();export const watcher=effect(()=>seen.push(a.n));`);
 assert.equal(module.a.twice,0);assert.equal(module.a.twice,0);assert.equal(module.evaluations,1);assert.equal(module.a.add(2),6);assert.deepEqual(module.seen,[0,3]);assert.equal(module.b.twice,0);await module.a.later();assert.deepEqual(module.seen,[0,3,4,5]);module.watcher.dispose();
});
test('rest omits destructured keys, intrinsic spreads preserve other keys and explicit attributes win',async()=>{
 const m=await execute(`
 function A({id,...rest}: Props){return <Input {...rest} id={id} value="x"/>}
 export const input=A({id:'one',maxLength:5,value:'before'});
 const props={rows:3};
 export const area=<TextArea {...props}/>;`);
 assert.deepEqual(m.input.props,{maxLength:5,id:'one',value:'x'});
 assert.deepEqual(m.area.props,{rows:3});
});

test('Web uses JS binding rules for rest, nested and computed destructuring',async()=>{
 const m=await execute(`
 const key='a';
 function B(props){return <Text>{props.a}</Text>}
 function A({...rest}){return <B {...rest}/>}
 export const all=A({a:2}).props;
 export const direct=(({...rest})=>rest)({a:3});
 export const wrapped=(({...rest})=>({rest}))({a:4});
 export const nested=(({a:{x}})=><Text>{x}</Text>)({a:{x:5}});
 export const computed=(({[key]:x})=><Text>{x}</Text>)({a:6});
 export const local=(props=>{const {a}=props;return <Text>{a}</Text>})({a:7});`);
 assert.deepEqual([m.all,m.direct,m.wrapped],[{a:2},{a:3},{rest:{a:4}}]);
 assert.deepEqual([m.nested,m.computed].map(v=>v.props.children),[5,6]);
 assert.equal(m.local.props.children.read(),7,'a destructured prop is read where it is used');
});

test('native typed spread: the keys the source type declares, guarded by \'k\' in src; later explicit attributes win; a component takes it too',()=>{
 for(const [name,keys] of [['Input',['id','maxLength','value']],['TextArea',['rows']],['B',[]]]) {
   const f=lapis(),{w,tt,n,s,u,fn,input,imported,run,str}=f;
   const opt=(key,type)=>({name:key,type,flags:T.MEM_OPTIONAL});
   const type=name==='TextArea'?tt.internObject({members:[opt('rows',n)]})
     :tt.internObject({members:[opt('maxLength',n),opt('value',s),opt('children',u),opt('nope',n)]});
   const spread=T.emitUnary(w,T.TK_JSX_SPREAD,T.NO_TYPE,input('src',type));
   const factory=w.addImport('@lapisui/core:src/jsx-runtime.ts','jsx',T.IMP_FUNC,fn(u,u,u));
   const items=[spread];
   if(name==='Input')for(const key of ['id','value'])items.push(T.emitUnary(w,T.TK_JSX_ATTR,T.NO_TYPE,str(key),w.internStr(key)));
   const tag=imported(name==='B'?'app:src/view.ts#B':'@lapisui/core:src/dom/elements.ts#'+name,fn(u,u));
   const site=T.emitCallRecv(w,T.TK_JSX_ELEM,u,tag,factory,items);
   const {diagnostics,reader}=run(macro,site);
   assert.deepEqual(diagnostics,[]);
   if(name==='B') { assert.equal(f.target(site),'@lapisui/core:src/dom/commands.ts#component'); continue; }
   // a spread of a binding (here an import) reads it where it forwards a key: no IIFE
   assert.equal(f.target(site),'@lapisui/core:src/dom/commands.ts#hostElement');
   const list=commands(f,reader,site);
   const ids={id:1,maxLength:15,value:11,rows:16};
   for(const key of keys){
     const forKey=list.filter(c=>(c.name==='setAttr'||c.name==='attrEffect')&&reader.readNum(c.args[0])===ids[key]);
     assert.equal(forKey.length,1,key);
     assert.equal(forKey[0].name,name==='Input'&&key!=='maxLength'?'setAttr':'attrEffect',key);
     assert.equal(forKey[0].guarded,key==='maxLength'||key==='rows',key+': guarded only when the spread alone supplies it');
   }
   assert.equal(list.filter(c=>c.name==='children').length,name==='Input'?1:0,'children from the spread');
 }
});

test('unsupported elements, styles and decorators give located diagnostics',()=>{
 const bad=`import { View } from '@lapisui/core';
 import { tracked, cached, batched } from '@lapisui/core/signals';
 const a=<div/>;
 const b=<View style="x"/>;
 declare function getName():string; class C {
   @tracked x=0;
   @tracked accessor y:number;
   @cached z=0;
   @batched q=0;
   @tracked accessor [getName()]=0;
   @tracked @cached accessor pair=0;
 }`;
 assert.throws(()=>checkTypes('bad',bad),e=>{
   for (const [line,reason] of [[3,/div/],[4,/style|CSSProperties/],[6,/decorator/],[7,/initializer/],
     [8,/decorator/],[9,/decorator/],[10,/computed property name/],[11,/decorator/]]) {
     const msg=e.stdout.split('\n').find(s=>s.includes('bad.tsx('+line+','));
     assert.match(msg,reason,e.stdout);
   }
   return true;
 });
});

test('native signal decorators validate declaration kind, initializer, static and generator flags',()=>{
 for(const [mark,kind,flags,message] of [
   ['tracked',T.DECL_FIELD,0,/accessor/],['tracked',T.DECL_GETTER,0,/initializer/],
   ['cached',T.DECL_FIELD,0,/getter/],['batched',T.DECL_FIELD,0,/method/],
   ['batched',T.DECL_METHOD,T.DECL_FLAG_GENERATOR,/generators/],
   ['tracked',T.DECL_GETTER,T.DECL_FLAG_STATIC,/static/],
 ]) {
   const {w,tt,b,v,fn,imported,run}=lapis();
   const cls=w.addDecl('C','C',T.DECL_CLASS,tt.internClass(T.makeDefKey(w.moduleKey,'C')));
   const member=w.addDecl('C.x','x',kind,fn(v),flags,T.NO_NODE,T.defRefIndex(cls));
   if(kind===T.DECL_METHOD) w.setDeclBody(member,b.fnExpr(fn(v),member,b.block([]),[],T.FLAG_FN_GENERATOR));
   const site=w.allocNode(T.TK_DECORATOR,0,T.NO_TYPE,imported('@lapisui/core:src/signals/tracked.ts#'+mark,fn(v)),member);
   w.addRoot(site);
   const {diagnostics}=run(macro,site);
   assert.equal(diagnostics.length,1);
   assert.match(diagnostics[0].message,message);
 }
 for(const text of ['class C {@unknown accessor x=0}','class C {@tracked accessor x=0}'])assert.equal(transform({text,file:'other.ts'}).code,text);
});

test('the Web import is a native-only diagnostic',()=>{
 const web=createContext();
 const file='app:src/web.ts';
 const text="import { registerWebClasses } from '@lapisui/core/web';";
 assert.equal(transform({file,text}).code,text);
 const {w,fn,v}=lapis(file);
 const ref=w.addImport('@lapisui/core:src/web.ts','registerWebClasses',T.IMP_FUNC,fn(v));
 const ctx=T.createTirMacroCtx({work:w,importIndex:T.defRefIndex(ref),expansionId:1});
 macro(ctx);
 assert.deepEqual(ctx.diagnostics,[]);
 web.add(contributions(w));
 assert.throws(()=>nativeModule(web),/app:src\/web\.ts:1:1: @lapisui\/core\/web is unavailable on the native target/);
 assert.doesNotThrow(()=>web.webModule());
});
test('plain TS, imports, collision-free names, function expressions and nested block shadowing',()=>{
 assert.equal(transform({text:'const n = 1;',file:'a.ts'}).code,'const n = 1;');
 assert.match(transform({text:"import { View, Text, Input, TextArea } from '@lapisui/core';\n"+'import {tracked, type TrackedArray} from "@lapisui/core/signals";const a=tracked.Array();',file:'a.ts'}).code,/tracked/);
 const code=transform({text:"import { View, Text, Input, TextArea } from '@lapisui/core';\n"+'const _lapis_1=1; const A=function({a}:P){ { const a=2; console.log(a); } function a(){} return <Text>{a}</Text>};',file:'a.tsx'}).code;
 assert.match(code,/_lapis_2/);assert.match(code,/console.log\(a\)/);
 assert.match(transform({text:"import { View, Text, Input, TextArea } from '@lapisui/core';\n"+'const A=function Name({a}:P){return <Text>{a}</Text>};',file:'a.tsx'}).code,/function Name/);
 assert.match(transform({text:"import { View, Text, Input, TextArea } from '@lapisui/core';\n"+'const A=()=> <View>{/*comment*/} {null} <Text/> </View>;',file:'a.tsx'}).code,/null/);
 assert.match(transform({text:"import { View, Text, Input, TextArea } from '@lapisui/core';\n"+'function A(props:P){const child=()=>{const {a}=props;return a;};return <Text/>}',file:'a.tsx'}).code,/const \{ a \} = props/);
});
test('TSX preserves contextual callback types and optional rest properties under strict tsc',async()=>{
 const base='@lapisui/core';
 const dom='@lapisui/core';
 const source=`import { View, Text, Input, TextArea } from '@lapisui/core';
import type {} from ${JSON.stringify(dom)}; import {For,Show,ErrorBoundary} from ${JSON.stringify(base)}; import type {InputProps} from ${JSON.stringify(base)};
 const items = ['x'];
 function App({id, ...rest}: {id:string; value?:string}) {return <View><Input {...rest} id={id} onInput={e=>{const v:string=e.currentTarget.value;}} ref={el=>el.focus()}/><For each={items}>{(item,index)=><Text>{item.toUpperCase()}{index.value}</Text>}</For><Show when={items[0]}>{value=><Text>{value.value.toUpperCase()}</Text>}</Show><ErrorBoundary fallback={(err,reset)=><View onClick={reset}>{String(err)}</View>}><Text>safe</Text></ErrorBoundary></View>;}
 const Other=(props:{onChange:(value:number)=>void})=><Text/>;
 const Demo=()=> <Other onChange={n=>{const num:number=n;}}/>;`;
 checkTypes('contextual',source);
});
test('components that destructure their props follow the caller, as natively (lapis/test/host/native-props.ts)',async()=>{
 const ui=fileURLToPath(new URL('../../lapis/dist/testing.js',import.meta.url));
 const source=readFileSync(new URL('../../lapis/test/fixtures/destructured.tsx',import.meta.url),'utf8');
 const code=ts.transpile(transform({file:'destructured.tsx',text:source,options:{runtime}}).code,{target:ts.ScriptTarget.ES2022}).outputText;
 writeFileSync(dir+'/destructured.mjs',code);
 const {App,check}=await import(pathToFileURL(dir+'/destructured.mjs').href),{renderTest}=await import(ui);
 const app=renderTest(App);
 check(id=>app.find('text',{id}).text,()=>app.find('view').click(),(actual,expected)=>assert.equal(actual,expected));
 app.dispose();
});
test('destructured props: what stays eager, and the shapes a lazy read is written in',()=>{
 const lower=text=>transform({file:'a.tsx',text}).code.split('\n').slice(1).join('\n').replaceAll(/_(\w+?)_1/g,'_$1');
 const has=(text,...parts)=>{const code=lower(text);for(const part of parts)assert.ok(code.includes(part),part+' in\n'+code);};
 has('const A=({a})=><T x={a}/>;','(_props) => _lapis.jsx(T, { get "x"() { return _props.a; } })');
 has('const A=({a=f(),b=-1,c:d="s"})=><T a={a} b={b} d={d}/>;','const { a = f() } = _props; return','"a": a','_props.b !== undefined ? _props.b : -1','_props.c !== undefined ? _props.c : "s"');
 has('function A({a,...rest}){g(rest);return <T {...rest} a={a}/>;}','const { a, ...rest } = _props;','return _props.a;');
 has('function A({"x-y":a,f}){f(a);f`t`;new f();return <T.U k={a}/>;}','(0, _props.f)(_props["x-y"])','(0, _props.f) `t`','new _props.f()');
 has('function A(p){const {a}=p;return <a.B>{xs.map(p=>p+a)}</a.B>;}','const _props = p;','jsx(_props.a.B,','p + _props.a');
 has('function A({a}){a.n=1;return <T a={a}/>;}','_props.a.n = 1');
 has('function A({l}){return <V use={a11y({l})}/>;}','{ l: _props.l }');
 for(const text of ['function A({a}){a=1;return <T a={a}/>;}','function A({a}){[a]=[1];return <T a={a}/>;}','function A({a}){var a;return <T a={a}/>;}','function A({a:{b}}){return <T a={b}/>;}','function A({a}){return a;}const x=<T/>;'])
  assert.doesNotMatch(lower(text),/_props/,text);
});
test('defaults may refer to preceding destructured props',async()=>{
 const ui=fileURLToPath(new URL('../../lapis/dist/testing.js',import.meta.url));
 const module=await execute(`import {renderTest} from ${JSON.stringify(ui)};function A({a,b=a}:{a:string;b?:string}){return <Text>{b}</Text>;}export const app=renderTest(()=><A a="ok"/>);`);
 assert.equal(module.app.find('text').text,'ok');module.app.dispose();
});
test('syntax errors, lexical catch/loop bindings, ordinary helpers and private storage collisions',async()=>{
 const broken="import { View } from '@lapisui/core';\nconst broken = <View>";
 const sf=parse('broken.tsx',broken);
 const diagnostic=ts.transpile(broken,{fileName:'broken.tsx',jsx:ts.JsxEmit.Preserve}).diagnostics.find(d=>d.code===17008);
 assert.equal(sf.getLineAndCharacterOfPosition(diagnostic.pos).line,1);
 assert.throws(()=>transform({text:broken,file:'broken.tsx'}),e=>e instanceof TransformError&&e.message===diagnostic.text);
 const plain=transform({text:"import { View, Text, Input, TextArea } from '@lapisui/core';\n"+'function helper({a}:{a:number}) {return a;}',file:'plain.ts'}).code;assert.equal(plain,"import { View, Text, Input, TextArea } from '@lapisui/core';\n"+'function helper({a}:{a:number}) {return a;}');
 const ui=fileURLToPath(new URL('../../lapis/dist/testing.js',import.meta.url));
 const module=await execute(`import {renderTest} from ${JSON.stringify(ui)};
 function A({a}: {a:string}) {
   let values:string[]=[];
   try {throw 'caught';} catch(a) {values.push(String(a));}
   for(const a of ['loop'])values.push(a);
   for(let a=0;a<1;a++)values.push(String(a));
   for(const a in {key:1})values.push(a);
   const {a:other}={a:'renamed'};values.push(other);
   if(values.join(',')!=='caught,loop,0,key,renamed')throw Error(values.join(','));
   return <Text>{a}</Text>;
 }
 function B({p0,__get0}:{p0:string;__get0:string}) {return <Text>{p0}{__get0}</Text>;}
 export const app=renderTest(()=><View><A a="outer"/><B p0="x" __get0="y"/></View>);`);
 assert.deepEqual(module.app.findAll('text').map(n=>n.text),['outer','xy']);module.app.dispose();
});

test('only an eager exit argument reattaches on signal changes, callback literals read at exit',async()=>{
 const m=await execute(`import {exit as leave, Show} from '@lapisui/core'; import {renderTest} from '@lapisui/core/testing';
 import {signal} from '@lapisui/core/signals';
 export const values=[],n=signal(1),open=signal(true);
 function make(value){return ()=>{values.push('eager:'+value)}}
 export const app=renderTest(()=><Show when={open.value}><View>
   <View use={leave(make(n.value))}/>
   <View use={leave(el=>{values.push('arrow:'+n.value)})}/>
   <View use={leave(function(el){values.push('function:'+n.value)})}/>
 </View></Show>);`);
 assert.deepEqual(m.values,[]);
 m.n.value=2;
 assert.deepEqual(m.values,['eager:1']);
 m.open.value=false;
 await m.app.settle();
 assert.deepEqual(m.values.sort(),['arrow:2','eager:1','eager:2','function:2']);
 m.app.dispose();
 assert.deepEqual(transform({text:'const exit=x=>x;exit(n.value)',file:'plain.ts'}).warnings,[]);
});

test('style property getters bind independently',async()=>{
 const m=await execute(`import {signal} from '@lapisui/core/signals';
 export const w=signal(10), o=signal(0.5); export let widths=0, opacities=0;
 function width(){widths++;return w.value} function opacity(){opacities++;return o.value}
 export const tree=<View style={{get width(){return width()},get opacity(){return opacity()},display:'flex'}}/>;`);
 const {renderTest}=await import('../../lapis/dist/testing.js');const t=renderTest(()=>m.tree);const a=m.widths,b=m.opacities;m.w.value=20;assert.equal(m.widths,a+1);assert.equal(m.opacities,b);assert.equal(t.find('view').element.styles.width,20);t.dispose();
});

test('native rejects opaque styles, Web preserves shorthand and literal keys',()=>{
 for(const [value,reason] of [
   [f=>f.object({madeUp:f.num(2)}),/unknown style property 'madeUp'/],
   [f=>f.b.objectLit(f.u,[f.b.objSpread(f.input('styles',f.u))]),/spreads and computed keys/],
   [f=>f.str('width: 2px'),/style must be an object/],
   [f=>f.b.objectLit(f.u,[f.b.objAccessor(f.w.internStr('width'),f.b.fnExpr(f.fn(f.n),T.NO_DEF,f.b.block([f.b.returnStmt(f.num(2))]),[]),T.NO_NODE)]),/style literals require named properties/],
 ]) {
   const f=lapis();
   const site=f.jsx('@lapisui/core:src/dom/elements.ts#View',{style:value(f)});
   assert.match(f.run(macro,site).diagnostics[0].message,reason);
 }
 assert.throws(()=>checkTypes('style',"import {View} from '@lapisui/core'; const name='madeUp'; const el=<View style={{[name]:2}}/>;"),e=>/madeUp|\[name\]/.test(e.stdout));
 const result=transform({text:"import {View} from '@lapisui/core';const width=2;const el=<View style={{width,'opacity':0.5}}/>;",file:'style.tsx'});
 assert.match(result.code,/"style": \{ width, 'opacity': 0.5 \}/);
});
test('UI metadata derives from the compiler schema and preserves every property and enum',async()=>{
 const {styleTable}=await import('../../lapis/dist/generated/style-table.js');const {NAMES,PROPS,ENUMS,KIND}=await import('../dist/lapis-compiler/src/style-props.js');
 assert.deepEqual(Object.keys(styleTable),[...NAMES.keys()]);
 for(const [name,entry] of NAMES){assert.equal(styleTable[name].level,entry.level);if(entry.kind===KIND.enum)assert.deepEqual(styleTable[name].values,Object.keys(ENUMS[PROPS[entry.props[0]][0]]));}
});
test('JSX tag and exit references resolve to the original lexical bindings',()=>{
 const source=`import {View,exit} from '@lapisui/core';
 const a=<View/>;
 function A(View:()=>unknown){return <View/>}
 function B(){ {const View=custom; const b=<View/>;} return <View/>}
 function C(){if(false){var View=custom;}return <View/>}
 function D(){try{}catch(View){return <View/>}}
 function E(){for(const View of values){const e=<View/>}}
 function F(){switch(x){case 1:const View=custom;return <View/>}}
 const G=function View(){return <View/>};
 function H({View}:Props){return <View/>}
 function I(){const {name:View}=props;return <View/>}
 function J(){class View{};return <View/>}
 function K(){function View(){};return <View/>}
 function local(exit:Function){exit(n.value)};exit(n.value);`;
 const {code}=transform({file:'shadow.tsx',text:source});
 const {program,checker}=ts.createProgram(['/shadow.ts'],{noLib:true,types:[]},{virtual:{'/shadow.ts':code},isolated:true});
 const sf=program.getSourceFile('/shadow.ts');
 const counts={View:0,exit:0};
 let sites=0;
 function visit(node){
   if(ts.isCallExpression(node)){
     const callee=node.expression.name?.text==='jsx'?node.arguments[0]:node.expression;
     const tag=callee.name?.text==='View'?callee.name:callee; // H reads its prop: _props.View
     if(tag.text==='View'||tag.text==='exit'){
       sites++;
       if(checker.getSymbolAtLocation(tag)?.declarations.some(d=>d.kind===ts.SyntaxKind.ImportSpecifier)) counts[tag.text]++;
     }
   }
   node.forEachChild(visit);
 }
 visit(sf);
 assert.equal(sites,15);
 assert.deepEqual(counts,{View:2,exit:1});
});
test('Await aliases, resource values, catch and style retain strict contextual typing',async()=>{
 const source=`import { Await as Waiting, View, Text } from '@lapisui/core';
 import { computed } from '@lapisui/core/signals';
 const resource=computed.async(async()=>({name:'ready'}));
 const App=()=> <><Waiting of={resource} catch={error=><Text>{String(error)}</Text>}>{(value,pending)=><View style={{width:pending.value?10:20,display:'flex'}}>{value.value.name.toUpperCase()}</View>}</Waiting><Waiting of={Promise.resolve(3)}>{value=><Text>{value.value.toFixed()}</Text>}</Waiting></>;`;
 checkTypes('await',source);
});
test('Theme.Provider colorScheme is a compile-time error: the color scheme is set only at the root',()=>{
 for(const [name,text] of [
   ['scheme',"import { Theme, View } from '@lapisui/core';\nconst a=<Theme.Provider value={{colors:{},colorScheme:'dark'}}><View/></Theme.Provider>;"],
   ['alias',"import { Theme as T, View } from '@lapisui/core';\nconst colorScheme='dark';const a=<T.Provider value={{colorScheme}}><View/></T.Provider>;"],
 ]) {
   assert.throws(()=>checkTypes(name,text),e=>e.stdout.includes(name+'.tsx(2,'+(text.split('\n')[1].lastIndexOf('colorScheme')+1)+')')&&/colorScheme.*ThemeOverride/.test(e.stdout));
 }
 checkTypes('mine',"import { View } from '@lapisui/core';\nconst Theme={Provider:(props:{value:{colorScheme:string};children:unknown})=><View/>};const a=<Theme.Provider value={{colorScheme:'dark'}}><View/></Theme.Provider>;");
 checkTypes('ok',"import { Theme, View } from '@lapisui/core';\nconst a=<Theme.Provider value={{colors:{'brand-500':'red'}}}><View/></Theme.Provider>;");
});

test('native rejects colorScheme and recommends the app-wide setting',()=>{
 const {w,u,fn,b,imported,object,str,run}=lapis();
 const tag=b.prop(u,imported('@lapisui/core:src/styling/theme.ts#Theme',u),w.internStr('Provider'));
 const attr=T.emitUnary(w,T.TK_JSX_ATTR,T.NO_TYPE,object({colorScheme:str('dark')}),w.internStr('value'));
 const factory=w.addImport('@lapisui/core:src/jsx-runtime.ts','jsx',T.IMP_FUNC,fn(u,u,u));
 const site=T.emitCallRecv(w,T.TK_JSX_ELEM,u,tag,factory,[attr]);
 assert.equal(run(macro,site).diagnostics[0].message,"Theme.Provider: colorScheme is app-wide; call Theme.setColorScheme('light' | 'dark' | 'system') at the app root");
});

test('props are object literals: getters for reactive values, plain fields for events and callbacks, no hoisted classes',()=>{
 const {code}=transform({file:'shape.tsx',text:`import { View, Text, For, Show } from '@lapisui/core';
const items=['x'];
export const a=<View class={cls.value} onClick={()=>go()} style={{width:w.value,display:'flex'}}><For each={items} exitMode="wait">{(item,index)=><Text>{item}{index.value}</Text>}</For><Show when={maybe.value}>{v=><Text>{v.value}</Text>}</Show></View>;`});
 assert.doesNotMatch(code,/\bclass\s|\bnew\s/);
 assert.match(code,/\{ get "class"\(\) \{ return cls\.value; \}/);
 assert.match(code,/"onClick": \(\) => go\(\)/);
 assert.match(code,/get "style"\(\) \{ return \{ width: w\.value, display: 'flex' \}; \}/);
 assert.match(code,/\.jsx\(For, \{ "each": items, "exitMode": "wait", children: \(item, index\) =>/);
 assert.match(code,/\.jsx\(Show, \{ get "when"\(\) \{ return maybe\.value; \}, children: v =>/);
});

test('lexical this, super and arguments stay bound in reactive children and callback props',async()=>{
 const m=await execute(`
 class Base {get value(){return 3}}
 class C extends Base {
   x=1;
   render(){return <Text>{this.x}{super.value}</Text>}
   event(){return <View onClick={()=>this.x++}>{function(){return this}}</View>}
 }
 export const c=new C(), children=c.render().props.children, event=c.event().props;
 function f(...args){return <View id={args[0]}>{arguments[0]}</View>}
 export const props=f('first').props;`);
 assert.deepEqual(m.children.map(v=>v.read()),[1,3]);
 assert.equal(m.props.id,'first');
 assert.equal(m.props.children.read(),'first');
 assert.equal(typeof Object.getOwnPropertyDescriptor(m.props,'id').get,'function');
 m.event.onClick();
 assert.equal(m.children[0].read(),2);
 assert.equal(m.event.children.call(m.c),m.c);
});
test('object-literal props keep contextual callback types for every generic control-flow tag under strict tsc',async()=>{
 const source=`import { View, Text, Show, Else, Match, Switch, For, Await, ErrorBoundary } from '@lapisui/core';
import { tracked } from '@lapisui/core/signals';
const mixed: (string | number)[] = ['a', 2];
const words = ['a']; const nums = tracked.Array<number>(); let maybe: number | undefined = 1;
export const App=()=> <View>
 <For each={words} exitMode="wait" by={w=>w.length} onExited={w=>{const s:string=w;}}>{(word,index)=>{const s:string=word.value;const i:number=index.value;return <Text>{s}{i}</Text>;}}</For>
 <For each={mixed} where={(x): x is string => typeof x === 'string'}>{x=><Text>{x.toUpperCase()}</Text>}</For>
 <For each={mixed} by={x=>String(x)} where={(x): x is number => typeof x === 'number'}>{x=><Text>{x.value.toFixed()}</Text>}</For>
 <For each={nums}>{n=><Text>{n.toFixed(1)}</Text>}</For>
 <Show when={maybe} exitMode="popLayout">{v=>{const n:number=v.value;return <Text>{n}</Text>;}}<Else><Text>-</Text></Else></Show>
 <Switch exitMode="sync"><Match when={words[0]}>{w=><Text>{w.value.toUpperCase()}</Text>}</Match></Switch>
 <Await of={Promise.resolve({name:'n'})} catch={e=><Text>{String(e)}</Text>}>{(value,pending)=><Text>{value.value.name}{String(pending.value)}</Text>}</Await>
 <ErrorBoundary fallback={(error,reset)=><View onClick={reset}><Text>{String(error)}</Text></View>}><Text>ok</Text></ErrorBoundary>
 <View data-k={words[0]} style={{display:'flex',flexDirection:'row'}} />
</View>;`;
 checkTypes('objlit',source);
 const wrong=`import { For, Text } from '@lapisui/core';\nconst words=['a'];\nexport const A=()=> <For each={words}>{w=>{const n:number=w;return <Text>{n}</Text>;}}</For>;`;
 assert.throws(()=>checkTypes('wrong',wrong),e=>/TS2322: Type 'string' is not assignable to type 'number'/.test(e.stdout));
});
test('getter return types of optional props type-check with and without exactOptionalPropertyTypes',async()=>{
 // motion's exit?: MotionTarget has no explicit | undefined (under exactOptionalPropertyTypes the undefined carried by P["exit"] cannot be assigned back);
 // View's class?: … | undefined allows undefined explicitly (a possibly undefined value must still be passable)
 const source=`import { View, Text } from '@lapisui/core';
import { animate } from '@lapisui/core/motion';
const maybe: string | undefined = undefined as string | undefined;
let n = 0;
export const A=()=> <View class={maybe} id={maybe} style={{width:n}}>
 <Text use={animate({initial:{opacity:0},animate:{opacity:n},exit:{opacity:0},transition:{duration:n}})}>hi</Text>
 <View use={animate({initial:false,animate:{x:n}})} class={maybe}/>
</View>;`;
 for(const exact of [true,false])checkTypes('optional',source,exact);
});
test('capitalized elements bind data hooks and a11y() reactively for native and web hosts',async()=>{
 const module=await execute(`import {signal} from '@lapisui/core/signals';import {renderTest} from '@lapisui/core/testing';import {a11y} from '@lapisui/core';
 export const state=signal('closed'),selected=signal(false);
 export const app=renderTest(()=><View data-state={state.value} use={[a11y({ get selected() { return selected.value; } })]}/>);`);
 const node=module.app.find('view').element;
 assert.equal(node.attributes.get('data-state'),'closed');assert.equal(node.attributes.get('aria-selected'),'false');
 module.state.value='open';module.selected.value=true;
 assert.equal(node.attributes.get('data-state'),'open');assert.equal(node.attributes.get('aria-selected'),'true');
 module.app.dispose();
});

test('intrinsic spreads preserve earlier props for absent keys and override present undefined',async()=>{
 const module=await execute(`import {renderTest} from '@lapisui/core/testing';
 export let kept=0,overridden=0;
 const sparse={style:{width:12}},clear={ref:undefined,id:undefined};
 export const app=renderTest(()=><View><View id="kept" ref={()=>kept++} {...sparse}/><View id="cleared" ref={()=>overridden++} {...clear}/></View>);`);
 assert.equal(module.kept,1);assert.equal(module.overridden,0);
 assert.equal(module.app.find('view',{id:'kept'}).element.styles.width,12);
 assert.equal(module.app.findAll('view',{id:'cleared'}).length,0);
 module.app.dispose();
});
