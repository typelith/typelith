// @lith-internals
// Refresh() / App.refresh() rebuild a root from its render fn; state outside the UI tree survives.
import test from 'node:test';import {spawnSync} from 'node:child_process';import assert from 'node:assert/strict';
import { View, Input, Show, NavigationStack, Single, Portal, portal, exit, refresh } from '../../dist/index.js';
import { Button } from '../../../lapis-primitives/dist/components/index.js';
import {renderTest} from '../../dist/testing.js';
import {signal,defer} from '../../dist/signals/index.js';
import {expression} from '../../dist/runtime/runtime.js';
// refresh() runs in a microtask; drain a few turns.
const tick=async()=>{for(let i=0;i<10;i++)await Promise.resolve();};

test('refresh blurs before ref cleanup, coalesces a refresh from blur and restores focus',async()=>{
 const log=[];let builds=0;
 const t=renderTest(()=>{
  builds++;
  return Input({id:'field',ref:()=>defer(()=>log.push('cleanup')),onBlur:()=>{log.push('blur');if(builds===1)t.refresh();}});
 });
 t.find(Input).focus();
 t.refresh();await tick();
 assert.deepEqual(log,['blur','cleanup']);
 assert.equal(builds,2);
 assert.equal(t.host.element(t.host.focused()),t.find(Input).element);
 t.dispose();
});

test('a window-owned portal keeps its focus while content rebuilds',async()=>{
 let blurs=0;
 const t=renderTest(()=>View({onClick:()=>portal(()=>Input({autofocus:true,onBlur:()=>blurs++}))}));
 t.find(View).click();
 const field=t.find(Input).element;
 t.refresh();await tick();
 assert.equal(blurs,0);
 assert.equal(t.host.element(t.host.focused()),field);
 t.dispose();
});

test('App.refresh disposes the component tree and runs the render fn again; outside signals survive',async()=>{
 const store=signal(1),log=[];let renders=0;
 function Counter(){renders++;const local=signal(0);defer(()=>log.push('cleanup '+renders));return Button({id:'b',onClick:()=>{local.value++;store.value++;},children:expression(()=>store.value+'/'+local.value)});}
 const t=renderTest(()=>View({id:'root',children:Counter({})}));
 const before=t.find('button').element;t.find('button').click();assert.equal(t.find('button').text,'2/1');
 t.refresh();assert.equal(renders,1,'refresh is deferred to a microtask');
 await tick();
 assert.equal(renders,2);assert.deepEqual(log,['cleanup 1']);
 assert.notEqual(t.find('button').element,before);assert.equal(before.parent,null);
 // The module-level store kept its value; component-local state started over.
 assert.equal(t.find('button').text,'2/0');
 store.value=5;assert.equal(t.find('button').text,'5/0');
 assert.equal(t.findAll(View).length,2,'the root and the headless Button');
 t.dispose();assert.deepEqual(log,['cleanup 1','cleanup 2']);
});

test('calls within one microtask coalesce; global refresh() reaches every mounted root',async()=>{
 let a=0,b=0;
 const ta=renderTest(()=>{a++;return View({});}),tb=renderTest(()=>{b++;return View({});});
 ta.refresh();ta.refresh();refresh();refresh();tb.refresh();
 await tick();assert.deepEqual([a,b],[2,2]);
 ta.refresh();await tick();assert.deepEqual([a,b],[3,2],'App.refresh only rebuilds its own root');
 ta.dispose();refresh();await tick();assert.deepEqual([a,b],[3,3],'disposed roots are not rebuilt');
 ta.refresh();await tick();assert.equal(a,3);
 tb.dispose();
});

test('refresh skips exit animations and removes nodes that were still exiting',async()=>{
 const open=signal(true),exits=[];let release;
 const t=renderTest(()=>View({children:[
  Show({get when(){return open.value;},exitMode:'popLayout',children:()=>View({id:'leaving',use:exit(()=>{exits.push('leaving');return new Promise(r=>release=r);})})}),
  View({id:'stays',use:exit(()=>{exits.push('stays');})}),
 ]}));
 const leaving=t.window.root.host.nodes.find(n=>n.attributes.get('id')==='leaving');
 open.value=false;assert.deepEqual(exits,['leaving']);assert.notEqual(leaving.parent,null,'still exiting');
 t.refresh();await tick();
 assert.equal(leaving.parent,null,'refresh drops exiting nodes at once');
 assert.deepEqual(exits,['leaving'],'no exit runs for the refreshed tree');
 assert.equal(t.findAll(View,{id:'stays'}).length,1);
 release();await t.settle();t.dispose();
});

test('navigation entries, window and layer roots survive a refresh',async()=>{
 let list,pages=0;
 const Page=p=>{pages++;return Button({children:p.id});};
 const t=renderTest(()=>{list=NavigationStack.entries({initial:[{id:'home'}]});return View({children:[NavigationStack({get entries(){return list;},scene:Single,children:e=>Page(e)}),Portal({children:View({id:'layer'})})]});},{window:{innerWidth:500}});
 list.push({id:'detail'});assert.deepEqual(t.findAll('button').map(b=>b.text),['detail']);
 const nav=t.window.navigation,entries=nav.entries().length,host=t.window.root.host,layers=host.layers();
 t.refresh();await tick();
 assert.deepEqual([...list].map(e=>e.id),['home','detail']);
 assert.deepEqual(t.findAll('button').map(b=>b.text),['detail']);
 assert.equal(t.window.navigation,nav);assert.equal(nav.entries().length,entries);assert.equal(t.window.innerWidth,500);
 assert.deepEqual(host.layers(),layers);assert.equal(t.findAll(View,{id:'layer'}).length,1);
 await list.back().finished;assert.deepEqual(t.findAll('button').map(b=>b.text),['home']);
 t.dispose();
});

test('a render fn that throws during refresh surfaces the error as an unhandled rejection',()=>{
 // node:test turns unhandled rejections into failures of the running test, so observe it in a child process.
 const script=`import {View} from './dist/index.js';import {renderTest} from './dist/testing.js';
let fail=false;const t=renderTest(()=>{if(fail)throw new Error('broken render');return View({});});fail=true;t.refresh();`;
 const result=spawnSync(process.execPath,['--input-type=module','-e',script],{cwd:new URL('../..',import.meta.url),encoding:'utf8'});
 assert.notEqual(result.status,0);assert.match(result.stderr,/broken render/);
});

test('a refresh queued while async cleanup is draining triggers a follow-up rebuild and honors state reset',async()=>{
 const {installRefresh}=await import('../../dist/runtime/runtime.js');
 const {LocalState}=await import('../../dist/signals/refresh.js');
 const {signalAt}=await import('../../dist/signals/core.js');
 const {jsx}=await import('../../dist/jsx-runtime.js');
 const hotReload=installRefresh(prev=>new LocalState(prev));
 let release,state,builds=0;
 function Box(){
  builds++;
  state=signalAt('n','number')(0);
  if(builds===1)defer(()=>new Promise(r=>{release=r;}));
  return View({});
 }
 const t=renderTest(()=>jsx(Box,{},undefined,'pkg:box#Box',false));
 state.value=12;
 hotReload();
 await Promise.resolve();
 assert.equal(builds,1,'still draining first async cleanup');
 t.refresh();
 await Promise.resolve();
 release();
 await tick();
 assert.equal(builds,2,'coalesced remount ran after drain finished');
 assert.equal(state.value,0,'explicit refresh reset was not lost during hotReload drain');
 t.dispose();
});
