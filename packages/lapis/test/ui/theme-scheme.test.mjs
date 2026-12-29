// @lith-internals
// Publish effective scheme without tearing down mounted content.
import test from 'node:test';import assert from 'node:assert/strict';
import {Theme,Scroll,Text,View,render} from '../../dist/index.js';
import {renderTest} from '../../dist/testing.js';import {jsx,expression} from '../../dist/jsx-runtime.js';
import {signal,effect} from '../../dist/signals/index.js';
import {Document} from './dom-fixture.mjs';
// refresh() runs in a microtask; drain a few turns.
const tick=async()=>{for(let i=0;i<10;i++)await Promise.resolve();};
const reset=async()=>{Theme.setColorScheme('system');await tick();};

test('Theme.colorScheme tracks effective changes and keeps every node alive',async()=>{
 await reset();
 let renders=0;const reads=[];
 const App=()=>{renders++;effect(()=>reads.push(Theme.colorScheme));return Scroll({children:Text({children:expression(()=>Theme.colorScheme+' '+Theme.color('background'))})});};
 const t=renderTest(()=>App(),{theme:{colors:{background:{light:'#fff',dark:'#000'}}}});
 const scroll=t.find(Scroll).element, text=t.find(Text).element, start=t.log().length;scroll.scrollTop=72;
 assert.equal(t.find(Text).text,'light #fff');assert.equal(Theme.colorSchemeSetting,'system');
 Theme.setColorScheme('dark');
 assert.equal(Theme.colorSchemeSetting,'dark');assert.equal(renders,1,'no remount');
 assert.deepEqual(reads,['light','dark'],'only the effect reran');
 assert.ok(t.log().includes('colorScheme dark dark'));
 await tick();
 assert.equal(renders,1);assert.equal(t.find(Text).text,'dark #000');
 Theme.setColorScheme('dark');await tick();assert.equal(renders,1,'the same setting is a no-op');
 Theme.setColorScheme('light');Theme.setColorScheme('dark');Theme.setColorScheme('light');await tick();
 assert.equal(renders,1,'rapid switches preserve the tree');assert.equal(t.find(Text).text,'light #fff');
 assert.equal(t.find(Scroll).element,scroll);assert.equal(scroll.scrollTop,72);assert.equal(t.find(Text).element,text);
 assert.deepEqual(t.log().slice(start).filter(op=>/^(create|remove)/.test(op)),[]);
 assert.throws(()=>Theme.setColorScheme('sepia'),RangeError);
 t.dispose();await reset();
});

test("'system' follows the window: a system switch updates only that window's roots",async()=>{
 await reset();
 let a=0,b=0;
 const ta=renderTest(()=>{a++;return Text({children:expression(()=>Theme.colorScheme)});});
 const tb=renderTest(()=>{b++;return Text({children:expression(()=>Theme.colorScheme)});});
 ta.setWindow({colorScheme:'dark'});
 assert.equal(ta.find(Text).text,'dark','tracked');
 await tick();
 assert.deepEqual([a,b],[1,1]);assert.equal(ta.find(Text).text,'dark');assert.ok(ta.log().includes('colorScheme system dark'));
 // With an explicit setting the system scheme does not matter.
 Theme.setColorScheme('light');await tick();assert.deepEqual([a,b],[1,1]);
 ta.setWindow({colorScheme:'light'});ta.setWindow({colorScheme:'dark'});await tick();assert.deepEqual([a,b],[1,1]);
 assert.equal(ta.find(Text).text,'light');
 ta.dispose();tb.dispose();await reset();
});

import {Scope,bindingEffect} from '../../dist/signals/core.js';
import {lexicalTheme} from '../../dist/styling/theme.js';
test('a static palette adds no dependency to its consumers',()=>{
 let before,after;
 const Read=()=>{const owner=Scope.current();before=owner.registrations;bindingEffect(lexicalTheme);after=owner.registrations;return null;};
 const t=renderTest(()=>Theme.Provider({value:{},children:jsx(Read,{})}));
 t.dispose();assert.ok(before===after,'static palette registered a reaction');
});

test('Theme.Provider tracks its getter in place; a setting made before render applies to the host',async()=>{
 await reset();
 const accent=signal('#a');let reads=0;
 const Read=()=>Text({children:expression(()=>Theme.color('brand-500')+' '+Theme.colorScheme)});
 Theme.setColorScheme('dark');await tick();
 const t=renderTest(()=>Theme.Provider({get value(){reads++;return {colors:{'brand-500':accent.value}};},children:[jsx(Read,{}),Theme.Provider({value:{spacing:{'2':3}},children:jsx(Read,{})})]}));
 assert.ok(t.log().includes('colorScheme dark dark'),'the host gets the setting at mount');
 assert.deepEqual(t.findAll(Text).map(n=>n.text),['#a dark','#a dark']);
 const nodes=t.findAll(Text).map(n=>n.element);
 assert.equal(reads,1);
 accent.value='#b';assert.equal(reads,2,'one tracked read per change for both readers');
 assert.deepEqual(t.findAll(Text).map(n=>n.text),['#b dark','#b dark']);
 t.findAll(Text).forEach((n,i)=>assert.equal(n.element,nodes[i]));
 t.refresh();await tick();assert.deepEqual(t.findAll(Text).map(n=>n.text),['#b dark','#b dark']);
 t.dispose();const before=reads;accent.value='#c';assert.equal(reads,before,'disposed provider releases its subscription');await reset();
});

test('the color scheme is set only at the root: Theme.Provider rejects colorScheme, nested providers follow the app-wide setting',async()=>{
 await reset();
 for(const colorScheme of ['dark','light','system'])
  assert.throws(()=>renderTest(()=>Theme.Provider({value:{colorScheme},children:Text({children:'x'})})),/Theme\.Provider: colorScheme is app-wide; call Theme\.setColorScheme\('light' \| 'dark' \| 'system'\) at the app root/);
 const Read=()=>Text({children:expression(()=>Theme.colorScheme+' '+Theme.color('background'))});
 const t=renderTest(()=>Theme.Provider({value:{colors:{background:{light:'#l',dark:'#d'}}},children:[jsx(Read,{}),Theme.Provider({value:{spacing:{'2':3}},children:jsx(Read,{})})]}));
 assert.deepEqual(t.findAll(Text).map(n=>n.text),['light #l','light #l']);
 Theme.setColorScheme('dark');await tick();
 assert.deepEqual(t.findAll(Text).map(n=>n.text),['dark #d','dark #d']);
 t.dispose();await reset();
});

test('Theme.colorScheme outside a render root reads the app-wide setting',async()=>{
 await reset();
 assert.equal(Theme.colorScheme,'light');Theme.setColorScheme('dark');assert.equal(Theme.colorScheme,'dark');
 await reset();
});

test('web: an explicit setting marks the document root; system removes the mark',async()=>{
 await reset();
 const doc=new Document();doc.documentElement=doc.createElement('html');let renders=0;
 const app=render(()=>{renders++;return View({});},doc.body);
 const root=doc.documentElement;
 assert.equal(root.getAttribute('data-lapis-color-scheme'),null);
 Theme.setColorScheme('dark');assert.equal(root.getAttribute('data-lapis-color-scheme'),'dark');
 await tick();assert.equal(renders,1);
 Theme.setColorScheme('system');assert.equal(root.getAttribute('data-lapis-color-scheme'),null);
 app.dispose();await reset();
});

test('extended palette switches in place, including the last slot', async () => {
  await reset();
  const t = renderTest(() => View({class:'bg-success/50', children:Text({
    children:expression(() => Theme.color('success') + ' ' + Theme.color('skeleton')),
  })}));
  try {
    const element = t.find(View).element;
    const start = t.log().length;
    for (const [mode, expected] of [['dark','#4ade80 #3f3f46'], ['light','#15803d #e4e4e7']]) {
      Theme.setColorScheme(mode);
      await tick();
      assert.equal(t.find(Text).text, expected);
      assert.equal(t.find(View).element, element);
    }
    assert.deepEqual(t.log().slice(start).filter(op => /^(create|remove)/.test(op)), []);
  } finally { t.dispose(); await reset(); }
});

test('plain overrides are snapshots and dropping a tracked override restores inheritance',()=>{
 const outer=signal('#111111'), override=signal(true), fixed={colors:{primary:{light:'#333333',dark:'#ababab'}}};
 const read=()=>Text({children:expression(()=>Theme.color('primary')+Theme.color('fg'))});
 const t=renderTest(()=>Theme.Provider({get value(){return {colors:{primary:outer.value,fg:outer.value}}},children:[
   Theme.Provider({value:fixed,children:jsx(read,{})}),
   Theme.Provider({get value(){return override.value?{colors:{primary:'#222222'}}:{}},children:jsx(read,{})}),
 ]}));
 const nodes=t.findAll(Text).map(n=>n.element);
 fixed.colors.primary.light='#444444';outer.value='#555555';
 assert.deepEqual(t.findAll(Text).map(n=>n.text),['#333333#555555','#222222#555555']);
 override.value=false;
 assert.deepEqual(t.findAll(Text).map(n=>n.text),['#333333#555555','#555555#555555']);
 t.findAll(Text).forEach((n,i)=>assert.equal(n.element,nodes[i]));
 t.dispose();
});

test('a color scheme set while the first root renders reaches that root',async()=>{
 Theme.setColorScheme('system');
 const wanted=signal('dark');
 const t=renderTest(()=>{effect(()=>Theme.setColorScheme(wanted.value));return Text({children:expression(()=>Theme.colorScheme)});});
 try{
  assert.equal(t.find(Text).text,'dark');assert.ok(t.log().includes('colorScheme dark dark'));
  wanted.value='light';await tick();
  assert.equal(t.find(Text).text,'light');
 }finally{await t.dispose?.();Theme.setColorScheme('system');}
});
