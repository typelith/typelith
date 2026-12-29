// @lith-internals
// A2 keyboard focus on the testing and Web hosts: Tab order with tabIndex (positive first,
// ascending, then 0 in tree order; -1 / disabled skipped; aria-disabled kept), aria-disabled not activated by clicks, focus traps (a modal
// Dialog and focusTrap) and the focusRing theme token. The native host's behaviour (default focus ring, scroll into view, keyboard
// scrolling) is covered by tests/lapis/traces/core/focus-keyboard.tsx.
import test from 'node:test';import assert from 'node:assert/strict';
import { View, Input, Portal, render, Theme, a11y, focusWithin } from '../../dist/index.js';
import {defer} from '../../dist/signals/index.js';
import { Button } from '../../../lapis-primitives/dist/components/index.js';
import {renderTest} from '../../dist/testing.js';
import {Dialog,focusTrap} from '../../../lapis-primitives/dist/components/index.js';
import {jsx} from '../../dist/jsx-runtime.js';
import {WebHost} from '../../dist/host/web/web.js';
import {Document} from './dom-fixture.mjs';

const ids=(t,order)=>order.map(n=>t.host.element(n).attributes.get('id'));

test('testing host: Tab order puts positive tabIndex first (ascending, ties in tree order), skips -1 and disabled, keeps aria-disabled',()=>{
 const t=renderTest(()=>View({children:[
  Button({id:'a',children:'a'}),View({use:[a11y({tabIndex:2})],id:'p2'}),Button({id:'off',disabled:true,children:'off'}),View({use:[a11y({tabIndex:-1})],id:'minus'}),
  Button({id:'aria',use:[a11y({disabled:'focusable'})],children:'aria'}),View({use:[a11y({tabIndex:1})],id:'p1'}),View({use:[a11y({tabIndex:2})],id:'p2b'}),View({use:[a11y({tabIndex:0})],id:'z'}),
 ]}));
 assert.deepEqual(ids(t,t.host.tabOrder(0)),['p1','p2','p2b','a','aria','z']);
 // Tab walks the same order and wraps; Shift+Tab goes back
 const node=id=>t.findAll('button').concat(t.findAll(View)).find(n=>n.element.attributes.get('id')===id);
 const seen=[];node('p1').focus();
 for(let k=0;k<6;k++){const id=t.host.element(t.host.focused()).attributes.get('id');seen.push(id);node(id).key('Tab');}
 assert.deepEqual(seen,['p1','p2','p2b','a','aria','z']);
 assert.equal(t.host.element(t.host.focused()).attributes.get('id'),'p1');
 t.find(View,{id:'p1'}).key('Tab',{shiftKey:true});assert.equal(t.host.element(t.host.focused()).attributes.get('id'),'z');
 t.dispose();
});

test('testing host: aria-disabled is focusable but a click does not activate it (nor its descendants)',()=>{
 const log=[];
 const t=renderTest(()=>[Button({id:'b',use:[a11y({disabled:'focusable'})],onClick:()=>log.push('b'),children:'b'}),
  View({id:'group',use:[a11y({disabled:'focusable'})],onClick:()=>log.push('group'),children:[Button({id:'inner',onClick:()=>log.push('inner'),children:'inner'})]}),
  Button({id:'ok',onClick:()=>log.push('ok'),children:'ok'})]);
 t.find('view',{id:'b'}).click();
 assert.equal(t.host.element(t.host.focused()).attributes.get('id'),'b');
 t.find('view',{id:'inner'}).click();t.find('view',{id:'ok'}).click();
 assert.deepEqual(log,['ok']);
 t.dispose();
});

test('testing host: a modal Dialog and focusTrap keep Tab inside and give focus back',async()=>{
 const t=renderTest(()=>[Button({id:'before',children:'before'}),Dialog({defaultOpen:false,get children(){return [Dialog.Trigger({id:'open',children:'open'}),Dialog.Portal({children:[Dialog.Popup({id:'dlg',children:[Button({id:'d1',children:'1'}),Button({use:[a11y({tabIndex:1})],id:'d2',children:'2'})]})]})];}})]);
 const id=()=>t.host.element(t.host.focused()).attributes.get('id');
 t.find('view',{id:'open'}).click();await t.settle();
 assert.equal(id(),'d2','first in Tab order: the positive tabIndex');
 t.find('view',{id:'d2'}).key('Tab');assert.equal(id(),'d1');
 t.find('view',{id:'d1'}).key('Tab');assert.equal(id(),'d2','Tab wraps inside the modal');
 t.find('view',{id:'d2'}).key('Tab',{shiftKey:true});assert.equal(id(),'d1');
 t.find('view',{id:'d1'}).key('Escape');await t.settle();
 assert.equal(id(),'open','focus returns to the trigger');
 t.dispose();
 const u=renderTest(()=>[Button({id:'x',children:'x'}),View({id:'trap',use:focusTrap(),children:[Button({id:'t1',children:'1'}),Button({id:'t2',children:'2'})]})]);
 const uid=()=>u.host.element(u.host.focused()).attributes.get('id');
 assert.equal(uid(),'t1');u.find('view',{id:'t2'}).focus();u.find('view',{id:'t2'}).key('Tab');assert.equal(uid(),'t1');
 u.find('view',{id:'t1'}).key('Tab',{shiftKey:true});assert.equal(uid(),'t2');
 u.dispose();
});

for(const restore of [false,true])test('dispose blurs before cleanup'+(restore?' even when cleanup restores focus':''),()=>{
 const log=[];
 let other;
 const t=renderTest(()=>View({
  use:[
   focusWithin({onFocusOut:()=>log.push('focusout')}),
   ()=>defer(()=>{
    log.push('cleanup');
    if(restore){
     other.focus();
     if(t.host.element(t.host.focused())===other)log.push('restored');
    }
   }),
  ],
  children:[
   Input({onBlur:()=>log.push('blur')}),
   Button({ref:el=>{other=el;},onFocus:()=>log.push('late focus'),onBlur:()=>log.push('late blur')}),
  ],
 }));
 t.find(Input).focus();
 t.dispose();
 assert.deepEqual(log,restore?['blur','focusout','cleanup','restored']:['blur','focusout','cleanup']);
 assert.equal(t.host.focused(),null);
});

test('dispose finishes and propagates a blur error',()=>{
 const error=Error('save failed'),log=[];
 const t=renderTest(()=>Input({autofocus:true,use:()=>defer(()=>log.push('cleanup')),onBlur:()=>{throw error;}}));
 assert.throws(()=>t.dispose(),e=>e===error);
 assert.deepEqual(log,['cleanup']);
 assert.deepEqual(t.host.children(0),[]);
});

test('dispose from blur leaves focusout and cleanup to the original call',ctx=>{
 const log=[];
 const t=renderTest(()=>Input({
  autofocus:true,onBlur:()=>{log.push('blur');t.dispose();log.push('returned');},
  use:[focusWithin({onFocusOut:()=>log.push('focusout')}),()=>defer(()=>log.push('cleanup'))],
 }));
 const dispose=ctx.mock.method(t.host,'dispose');
 t.dispose();
 assert.deepEqual(log,['blur','returned','focusout','cleanup']);
 assert.equal(dispose.mock.callCount(),1);
});

test('async disposal from blur waits for the original cleanup and shares its failure',async()=>{
 const error=Error('cleanup failed');
 let release,nested,calls=0,settled=false;
 const gate=new Promise(resolve=>{release=resolve;});
 const t=renderTest(()=>Input({
  autofocus:true,onBlur:()=>{nested=t[Symbol.asyncDispose]();},
  use:()=>defer(async()=>{calls++;await gate;throw error;}),
 }));
 t.dispose();
 nested.then(()=>{settled=true;},()=>{settled=true;});
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(settled,false);
 release();
 await assert.rejects(nested,e=>e===error);
 await assert.rejects(t[Symbol.asyncDispose](),e=>e===error);
 assert.equal(calls,1);
});

test('Web host: only the render owning a focused portal blurs it, even in another render target',()=>{
 const doc=new Document(),root=doc.createElement('main'),other=doc.createElement('aside');
 doc.body.insertBefore(root,null);doc.body.insertBefore(other,null);
 doc.defaultView.innerWidth=800;doc.defaultView.innerHeight=600;
 const first=render(()=>View({}),root);
 let field;
 const second=render(()=>Portal({target:root,children:Input({ref:el=>{field=el;},autofocus:true})}),other);
 assert.equal(doc.activeElement,field);
 first.dispose();
 assert.equal(doc.activeElement,field);
 second.dispose();
 assert.equal(doc.activeElement,null);
});

test('Web host: tabOrder puts positive tabindex first like the browser, keeps aria-disabled',()=>{
 const doc=new Document(),root=doc.createElement('main');doc.body.insertBefore(root,null);
 doc.defaultView.innerWidth=800;doc.defaultView.innerHeight=600;
 const app=render(()=>View({id:'box',children:[Button({id:'a',children:'a'}),View({use:[a11y({tabIndex:3})],id:'p3'}),View({use:[a11y({tabIndex:1})],id:'p1'}),Button({id:'aria',use:[a11y({disabled:'focusable'})],children:'aria'}),View({use:[a11y({tabIndex:-1})],id:'m'})]}),root);
 const all=(node,out=[])=>{out.push(node);for(const c of node.childNodes??[])all(c,out);return out;};
 const box=all(root).find(n=>n.attributes?.get?.('id')==='box');
 assert.deepEqual(new WebHost(root).tabOrder(box).map(n=>n.attributes.get('id')),['p1','p3','a','aria']);
 app.dispose();
});

test('Theme: the focusRing token follows the color scheme and can be overridden',()=>{
 let light,dark,custom;
 renderTest(()=>{light=Theme.color('focusRing');return View({});}).dispose();
 Theme.setColorScheme('dark');
 renderTest(()=>{dark=Theme.color('focusRing');return View({});}).dispose();
 Theme.setColorScheme('system');
 const Read=()=>{custom=Theme.color('focusRing');return View({});};
 renderTest(()=>Theme.Provider({value:{colors:{focusRing:'#ff0000'}},children:jsx(Read,{})})).dispose();
 assert.deepEqual([light,dark,custom],['#3b82f6','#60a5fa','#ff0000']);
});
