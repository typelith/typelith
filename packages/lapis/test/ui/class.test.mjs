// @lith-internals
// Class values: arrays at run time, the web atomic-class merge (later wins per property + variants) and unknown classes
// (development warns once and ignores, release throws; the same on native, see test/host/native-class.test.mjs).
import test from 'node:test';import assert from 'node:assert/strict';
import {Document} from './dom-fixture.mjs';
import {View,render} from '../../dist/index.js';
import {renderTest} from '../../dist/testing.js';
import {registerWebClasses} from '../../dist/web.js';
import {WebHost} from '../../dist/host/web/web.js';
import {classText} from '../../dist/styling/class.js';
import {signal} from '../../dist/signals/index.js';
import {createContext,transform} from '../../../lapis-compiler/dist/lapis-compiler/src/transform.js';
import {webAtoms} from '../../../lapis-compiler/dist/lapis-compiler/src/css.js';

function program(source){
 const ctx=createContext();
 ctx.add(transform({file:'app.tsx',text:'import {View} from "@lapisui/core";'+source}).collections);
 return {ctx,table:webAtoms(ctx).table,css:ctx.cssModule()};
}
const atomsOf=(table,token)=>table[token].filter((_,i)=>i%2===1);

test('classText flattens arrays in order and drops false/null/undefined; plain strings stay as written',()=>{
 assert.equal(classText('  a  b '),'  a  b ');
 assert.equal(classText(['a',false,null,undefined,['b',[' c ','']],'d']),'a b c d');
 assert.equal(classText([]),'');assert.equal(classText(false),undefined);assert.equal(classText(null),undefined);assert.equal(classText(undefined),undefined);
});

test('elements take ClassValue reactively; the host sees the joined string (testing host records it)',()=>{
 const on=signal(false),list=signal(['p-2',['m-1']]);
 const t=renderTest(()=>View({get class(){return list.value===undefined?undefined:['flex',on.value&&'bg-white',list.value];}}));
 const node=t.find('view').element;
 assert.equal(node.attributes.get('class'),'flex p-2 m-1');
 on.value=true;assert.equal(node.attributes.get('class'),'flex bg-white p-2 m-1');
 list.value=undefined;assert.equal(node.attributes.has('class'),false);
 t.dispose();
});

test('web: an element carries only non-conflicting atoms; the later class wins per property and variants',()=>{
 const {table,css}=program('const v=<View class={["p-4 pl-2", "px-8", "bg-red-500 hover:bg-blue-500", "bg-white", "group"]}/>;');
 registerWebClasses(table);
 try{
  const doc=new Document(),root=doc.createElement('main');doc.body.insertBefore(root,null);
  const big=signal(false),tone=signal('bg-white');
  const app=render(()=>View({get class(){return ['p-4 pl-2',big.value&&'px-8','bg-red-500 hover:bg-blue-500',tone.value,'group'];}}),root);
  const div=root.childNodes[0];
  const classes=()=>div.className.split(' ');
  const [pt,pr,pb,pl]=atomsOf(table,'p-4');
  // p-4 then pl-2: pl-2 replaces only the left padding
  assert.deepEqual(classes().slice(0,4),[pt,pr,pb,atomsOf(table,'pl-2')[0]]);
  assert.ok(!classes().includes(pl));
  // bg-white (later) replaces bg-red-500, the hover background stays
  assert.ok(classes().includes(atomsOf(table,'bg-white')[0]));assert.ok(!classes().includes(atomsOf(table,'bg-red-500')[0]));
  assert.ok(classes().includes(atomsOf(table,'hover:bg-blue-500')[0]));
  assert.ok(classes().includes('group'));
  // px-8 (later) replaces the left and right padding, also pl-2's
  big.value=true;
  assert.deepEqual(atomsOf(table,'px-8').filter(atom=>classes().includes(atom)).length,2);
  assert.ok(!classes().includes(atomsOf(table,'pl-2')[0]));assert.ok(classes().includes(pt)&&classes().includes(pb));
  // every atom on the element has a rule in the one stylesheet
  for(const atom of classes())if(atom!=='group')assert.match(css,new RegExp('\\.'+atom+'[:{]'));
  // dev: a class outside the program's table warns once and is ignored
  const warnings=[],warn=console.warn;console.warn=message=>warnings.push(message);
  try{
   tone.value='bg-green-500';assert.ok(!classes().includes(atomsOf(table,'bg-white')[0]));assert.ok(classes().includes(atomsOf(table,'bg-red-500')[0]));
   tone.value='bg-white';tone.value='bg-green-500';
  }finally{console.warn=warn;}
  assert.deepEqual(warnings,["lapis: unknown class 'bg-green-500' ignored (not a supported class, or not in any string literal of the program)"]);
  app.dispose();
 }finally{registerWebClasses(undefined);}
});

test('web: release throws on unknown classes, SVG icons use baseVal, no table passes strings through',()=>{
 const {table}=program('const v=<View class="w-4 h-4"/>;');
 registerWebClasses(table,false);
 try{
  const doc=new Document(),host=new WebHost(doc.body),node=host.createElement('view');host.insert(doc.body,node,null);
  host.setAttribute(node,'class','w-4 h-4');
  assert.equal(node.className,[...atomsOf(table,'w-4'),...atomsOf(table,'h-4')].join(' '));
  assert.throws(()=>host.setAttribute(node,'class','w-4 nope h-4'),/unknown class 'nope'/);
  host.setAttribute(node,'class',null);assert.equal(node.className,'');
  const icon=host.createElement('icon');icon.className={baseVal:''};host.setAttribute(icon,'class','h-4');assert.equal(icon.className.baseVal,atomsOf(table,'h-4')[0]);
  host.dispose();
 }finally{registerWebClasses(undefined);}
 const doc=new Document(),root=doc.createElement('main');doc.body.insertBefore(root,null);
 const app=render(()=>View({class:['raw',false,'names']}),root);
 assert.equal(root.childNodes[0].className,'raw names');app.dispose();
});

test('component class: the caller class goes after the component class and wins',()=>{
 const {table}=program('function Badge(props:{class?:string}){return <View class={["px-2 border", props.class]}/>;}const b=<Badge class="px-4"/>;');
 registerWebClasses(table);
 try{
  function Badge(props){return View({get class(){return ['px-2 border',props.class];}});}
  const doc=new Document(),root=doc.createElement('main');doc.body.insertBefore(root,null);
  const app=render(()=>Badge({class:'px-4'}),root);
  const classes=root.childNodes[0].className.split(' ');
  assert.deepEqual(atomsOf(table,'px-4').filter(atom=>classes.includes(atom)).length,2);
  assert.ok(atomsOf(table,'px-2').every(atom=>!classes.includes(atom)));
  app.dispose();
 }finally{registerWebClasses(undefined);}
});

test('renderTest strictClasses: a class outside the registered table throws instead of passing silently (P-04, #8)',()=>{
 const {table}=program('const v=<View class="w-4 h-4"/>;');
 // without strictClasses the testing host does not look at the table (existing behaviour)
 assert.doesNotThrow(()=>renderTest(()=>View({class:'nope'})).dispose());
 // strictClasses without a registered table is a configuration error, not a silent pass
 assert.throws(()=>renderTest(()=>View({class:'w-4'}),{strictClasses:true}),/strictClasses needs the class table/);
 registerWebClasses(table);
 try{
  const t=renderTest(()=>View({class:['w-4','h-4']}),{strictClasses:true});t.dispose();
  assert.throws(()=>renderTest(()=>View({class:'w-4 focus-visible:-outline-offset-2'}),{strictClasses:true}),/unknown class 'focus-visible:-outline-offset-2'/);
  // reactive changes after the first render are checked too
  const tone=signal('w-4');
  const app=renderTest(()=>View({get class(){return tone.value;}}),{strictClasses:true});
  assert.throws(()=>{tone.value='text-left-nope';},/unknown class 'text-left-nope'/);
  app.dispose();
 }finally{registerWebClasses(undefined);}
});
