// @lith-internals
// @lapisui/primitives on the testing host: Dialog, Popover, confirm / alert, focus and dismissal.
import test from 'node:test';import assert from 'node:assert/strict';
import { View, Text, Show } from '../../dist/index.js';
import { Button } from '../../../lapis-primitives/dist/components/index.js';
import {renderTest} from '../../dist/testing.js';
import {signal} from '../../dist/signals/index.js';
import {Dialog,Popover,confirm,alert} from '../../../lapis-primitives/dist/components/index.js';

const attr=(t,id,name)=>t.find(View,{id})?.element.attributes.get(name);
const nodeOf=(t,kind,q)=>t.find(kind,q).element;
const active=t=>t.window.root.host.active;

function dialogApp(props={},content={}){
 const changes=[];
 const t=renderTest(()=>[
  Button({id:'outside',children:'outside'}),
  Dialog(Object.defineProperties({onOpenChange:v=>changes.push(v),get children(){return [
   Dialog.Trigger({id:'trigger',children:'Open'}),
   Dialog.Portal({children:[Dialog.Backdrop({id:'overlay'}),
   Dialog.Popup({id:'content',...content,children:[Dialog.Title({children:'Title'}),Dialog.Description({children:'About'}),Button({id:'first',children:'first'}),Dialog.Close({id:'close',children:'Close'})]})]}),
  ];}},Object.getOwnPropertyDescriptors(props))),
 ]);
 return {t,changes};
}

test('Dialog: trigger opens a modal dialog with aria links, focus moves in, Tab cycles, Escape closes and focus returns',async()=>{
 const {t,changes}=dialogApp();
 const trigger=nodeOf(t,'view',{id:'trigger'});
 assert.equal(trigger.attributes.get('aria-haspopup'),'dialog');assert.equal(trigger.attributes.get('aria-expanded'),'false');
 assert.equal(trigger.attributes.get('data-state'),'closed');assert.equal(trigger.attributes.has('aria-controls'),false);
 assert.equal(t.findAll(View,{id:'content'}).length,0);
 t.find('button',{id:'trigger'}).click();
 assert.deepEqual(changes,[true]);
 const content=nodeOf(t,View,{id:'content'});
 assert.equal(content.attributes.get('role'),'dialog');assert.equal(content.attributes.get('aria-modal'),'true');
 assert.equal(trigger.attributes.get('aria-expanded'),'true');assert.equal(trigger.attributes.get('aria-controls'),'content');
 const title=nodeOf(t,Text,{text:'Title'}),about=nodeOf(t,Text,{text:'About'});
 assert.equal(content.attributes.get('aria-labelledby'),title.attributes.get('id'));assert.equal(content.attributes.get('aria-describedby'),about.attributes.get('id'));
 assert.equal(attr(t,'overlay','data-state'),'open');assert.equal(content.attributes.get('data-state'),'open');
 assert.equal(active(t),nodeOf(t,'view',{id:'first'}).id);
 // Tab stays inside (wraps both ways); the app content is blocked
 t.find('button',{id:'first'}).key('Tab');assert.equal(active(t),nodeOf(t,'view',{id:'close'}).id);
 t.find('button',{id:'close'}).key('Tab');assert.equal(active(t),nodeOf(t,'view',{id:'first'}).id);
 t.find('button',{id:'first'}).key('Tab',{shiftKey:true});assert.equal(active(t),nodeOf(t,'view',{id:'close'}).id);
 t.find('button',{id:'close'}).key('Tab',{shiftKey:true});assert.equal(active(t),nodeOf(t,'view',{id:'first'}).id);
 t.find('button',{id:'outside'}).click();assert.deepEqual(changes,[true]);
 t.find('button',{id:'first'}).key('Escape');
 assert.deepEqual(changes,[true,false]);assert.equal(t.findAll(View,{id:'content'}).length,0);
 assert.equal(active(t),trigger.id);assert.equal(trigger.attributes.get('data-state'),'closed');
 await t.settle();t.dispose();
});

test('Dialog: the overlay is an outside press, Close closes, content presses do not; a press on blocked content is not outside',()=>{
 const {t,changes}=dialogApp();
 t.find('button',{id:'trigger'}).click();
 t.find(View,{id:'content'}).click();t.find(Text,{text:'Title'}).click();assert.deepEqual(changes,[true]);
 t.find(View,{id:'overlay'}).click();assert.deepEqual(changes,[true,false]);
 t.find('button',{id:'trigger'}).click();t.find('button',{id:'close'}).click();assert.deepEqual(changes,[true,false,true,false]);
 // the overlay renders in the content's layer, before it
 t.find('button',{id:'trigger'}).click();
 const host=t.window.root.host,overlay=nodeOf(t,View,{id:'overlay'}),content=nodeOf(t,View,{id:'content'});
 assert.equal(overlay.parent,content.parent);assert.ok(host.nodes[overlay.parent].children.indexOf(overlay.id)<host.nodes[content.parent].children.indexOf(content.id));
 t.dispose();
});

test('Dialog: controlled open, defaultOpen, initialFocus, non-modal, preventDefault on Escape / outside keeps it open',()=>{
 const open=signal(false);
 const {t,changes}=dialogApp({get open(){return open.value;}});
 t.find('button',{id:'trigger'}).click();assert.deepEqual(changes,[true]);assert.equal(t.findAll(View,{id:'content'}).length,0);
 open.value=true;assert.equal(t.findAll(View,{id:'content'}).length,1);
 t.find(View,{id:'overlay'}).click();assert.deepEqual(changes,[true,false]);assert.equal(t.findAll(View,{id:'content'}).length,1);
 open.value=false;t.dispose();

 const second=dialogApp({defaultOpen:true});
 assert.equal(second.t.findAll(View,{id:'content'}).length,1);assert.equal(active(second.t),nodeOf(second.t,'button',{id:'first'}).id);second.t.dispose();
 const holder={};
 const fourth=dialogApp({},{initialFocus:()=>holder.t.find('button',{id:'close'}).element});holder.t=fourth.t;
 fourth.t.find('button',{id:'trigger'}).click();assert.equal(active(fourth.t),nodeOf(fourth.t,'button',{id:'close'}).id);fourth.t.dispose();

 const kept=[];
 const third=dialogApp({modal:false},{onEscapeKeyDown:e=>{kept.push('escape');e.preventDefault();},onPointerDownOutside:e=>{kept.push('outside');if(kept.length<3)e.preventDefault();}});
 third.t.find('button',{id:'trigger'}).click();
 const content=nodeOf(third.t,View,{id:'content'});
 assert.equal(content.attributes.has('aria-modal'),false);
 third.t.find('button',{id:'first'}).key('Escape');assert.deepEqual(third.changes,[true]);
 // non-modal: Tab is not trapped, the app is interactive, an outside press dismisses unless prevented
 third.t.find('button',{id:'close'}).key('Tab');assert.notEqual(active(third.t),nodeOf(third.t,'button',{id:'first'}).id);
 third.t.find('button',{id:'outside'}).click();assert.deepEqual(third.changes,[true]);
 third.t.find('button',{id:'outside'}).click();assert.deepEqual(third.changes,[true,false]);assert.deepEqual(kept,['escape','outside','outside']);
 third.t.dispose();
});

test('parts outside their root are errors',()=>{
 assert.throws(()=>renderTest(()=>Dialog.Trigger({children:'x'})),/Dialog\.Trigger must be inside <Dialog>/);
 assert.throws(()=>renderTest(()=>Popover.Content({children:'x'})),/Popover\.Content must be inside <Popover>/);
});

test('Popover: anchored to the trigger, outside press / Escape close, the trigger toggles, focus returns',()=>{
 const changes=[];
 const t=renderTest(()=>[Button({id:'elsewhere',children:'elsewhere'}),Popover({onOpenChange:v=>changes.push(v),get children(){return [
  Popover.Trigger({id:'trigger',children:'Open'}),
  Popover.Content({id:'content',placement:'top-end',offset:6,children:[Text({children:'Hello'}),Popover.Close({id:'close',children:'x'})]}),
 ];}})]);
 const host=t.window.root.host,trigger=nodeOf(t,'view',{id:'trigger'});
 t.find('button',{id:'trigger'}).click();
 const content=nodeOf(t,View,{id:'content'});
 assert.equal(trigger.attributes.get('aria-controls'),'content');assert.equal(content.attributes.get('role'),'dialog');
 assert.deepEqual([content.attributes.get('data-side'),content.attributes.get('data-align')],['top','end']);
 assert.deepEqual(host.anchors.get(content.id),{target:trigger.id,placement:{side:'top',align:'end',offset:6,padding:8,flip:true,shift:true}});
 assert.equal(content.styles.position,'absolute');
 assert.equal(active(t),nodeOf(t,'view',{id:'close'}).id);
 // the trigger is inside: its press does not dismiss, its click toggles
 t.find('button',{id:'trigger'}).click();assert.deepEqual(changes,[true,false]);assert.equal(host.anchors.has(content.id),false);
 t.find('button',{id:'trigger'}).click();t.find(Text,{text:'Hello'}).click();assert.deepEqual(changes,[true,false,true]);
 t.find('button',{id:'elsewhere'}).click();assert.deepEqual(changes,[true,false,true,false]);
 t.find('button',{id:'trigger'}).click();t.find('button',{id:'close'}).key('Escape');assert.deepEqual(changes.slice(4),[true,false]);assert.equal(active(t),trigger.id);
 t.find('button',{id:'trigger'}).click();t.find('button',{id:'close'}).click();assert.equal(changes.at(-1),false);
 t.dispose();
});

test('Popover: data-side is the side the content is on; Popover.Arrow is placed by the host on the content',()=>{
 const t=renderTest(()=>Popover({defaultOpen:true,get children(){return [Popover.Trigger({id:'trigger',children:'Open'}),
  Popover.Content({id:'content',placement:'bottom-end',children:Popover.Arrow({id:'arrow'})})];}}));
 const host=t.window.root.host,content=nodeOf(t,View,{id:'content'}),arrow=nodeOf(t,View,{id:'arrow'});
 const placed=()=>[content.attributes.get('data-side'),content.attributes.get('data-align')];
 assert.deepEqual(placed(),['bottom','end']);
 host.placeOn(content.id,'top');assert.deepEqual(placed(),['top','end']);
 host.placeOn(content.id,'bottom');assert.deepEqual(placed(),['bottom','end']);
 assert.equal(host.arrows.get(arrow.id),content.id);assert.equal(arrow.styles.position,'absolute');
 t.dispose();
});

test('Popover.Content fit: the children scroll inside the content, the arrow stays on it',()=>{
 const arrow=signal(true);
 const t=renderTest(()=>Popover({defaultOpen:true,get children(){return [Popover.Trigger({id:'trigger',children:'Open'}),
  Popover.Content({id:'content',fit:true,children:[Show({get when(){return arrow.value;},children:()=>Popover.Arrow({id:'arrow'})}),Text({id:'text',children:'Hello'})]})];}}));
 const host=t.window.root.host,content=nodeOf(t,View,{id:'content'}),parent=element=>host.element(host.nodes[element.id].parent);
 assert.equal(host.anchors.get(content.id).placement.fit,true);
 const scroller=parent(nodeOf(t,Text,{id:'text'}));
 assert.equal(scroller.kind,'scroll');assert.equal(parent(scroller).id,content.id);
 const placed=nodeOf(t,View,{id:'arrow'});assert.equal(parent(placed).id,content.id);assert.equal(host.arrows.get(placed.id),content.id);
 arrow.value=false;assert.equal(t.findAll(View,{id:'arrow'}).length,0);
 arrow.value=true;assert.equal(parent(nodeOf(t,View,{id:'arrow'})).id,content.id);
 t.dispose();
});

test('Popover.Anchor replaces the trigger as anchor; nested popovers dismiss from the top down',()=>{
 const t=renderTest(()=>Popover({defaultOpen:true,get children(){return [
  Popover.Anchor({id:'anchor'}),Popover.Trigger({id:'outer',children:'outer'}),
  Popover.Content({id:'one',children:Popover({get children(){return [Popover.Trigger({id:'inner',children:'inner'}),Popover.Content({id:'two',children:Text({children:'deep'})})];}})}),
 ];}}));
 const host=t.window.root.host;
 assert.equal(host.anchors.get(nodeOf(t,View,{id:'one'}).id).target,nodeOf(t,View,{id:'anchor'}).id);
 t.find('button',{id:'inner'}).click();assert.equal(t.findAll(View,{id:'two'}).length,1);
 // a press in the outer popover closes only the inner one; Escape closes the topmost first
 t.find(View,{id:'one'}).click();assert.equal(t.findAll(View,{id:'two'}).length,0);assert.equal(t.findAll(View,{id:'one'}).length,1);
 t.find('button',{id:'inner'}).click();t.find(Text,{text:'deep'}).click();assert.equal(t.findAll(View,{id:'two'}).length,1);
 t.find('button',{id:'inner'}).key('Escape');assert.equal(t.findAll(View,{id:'two'}).length,0);assert.equal(t.findAll(View,{id:'one'}).length,1);
 t.find('button',{id:'inner'}).click();
 t.find(View,{id:'anchor'}).click();assert.equal(t.findAll(View,{id:'one'}).length,1);assert.equal(t.findAll(View,{id:'two'}).length,0);
 t.dispose();
});

test('confirm(): modal alertdialog, focus on Cancel, OK resolves true, Escape false, focus returns; alert() resolves',async()=>{
 let result;
 const t=renderTest(()=>[Button({id:'ask',onClick:()=>{result=confirm('Delete?',{title:'Sure',okLabel:'Yes',cancelLabel:'No',classes:{ok:'ok'}});},children:'ask'}),Button({id:'tell',onClick:()=>{result=alert('Done',{classes:{ok:'shared'}});},children:'tell'})]);
 const ask=nodeOf(t,'button',{id:'ask'});
 t.find('button',{id:'ask'}).click();
 const dialog=t.findAll(View).find(v=>v.element.attributes.get('role')==='alertdialog').element;
 assert.equal(dialog.attributes.get('aria-modal'),'true');
 assert.equal(dialog.attributes.get('aria-labelledby'),nodeOf(t,Text,{text:'Sure'}).attributes.get('id'));
 assert.equal(dialog.attributes.get('aria-describedby'),nodeOf(t,Text,{text:'Delete?'}).attributes.get('id'));
 assert.equal(active(t),nodeOf(t,'button',{text:'No'}).id);assert.equal(nodeOf(t,'button',{text:'Yes'}).attributes.get('class'),'ok');
 t.find('button',{id:'tell'}).click();
 t.find('button',{text:'Yes'}).click();assert.equal(await result,true);assert.equal(active(t),ask.id);
 assert.equal(t.findAll('button',{text:'Yes'}).length,0);
 t.find('button',{id:'ask'}).click();t.find('button',{text:'No'}).key('Escape');assert.equal(await result,false);
 t.find('button',{id:'ask'}).click();t.find('button',{text:'No'}).click();assert.equal(await result,false);
 t.find('button',{id:'tell'}).click();assert.equal(active(t),nodeOf(t,'button',{text:'OK'}).id);assert.equal(t.findAll('button',{text:'Cancel'}).length,0);
 assert.equal(nodeOf(t,'button',{text:'OK'}).attributes.get('class'),'shared');
 t.find('button',{text:'OK'}).click();assert.equal(await result,undefined);
 t.dispose();
});

test('a Dialog closed by its Show owner restores focus; contents in Show inside Content follow the open state',async()=>{
 const shown=signal(false);
 const t=renderTest(()=>[Button({id:'before',children:'before'}),Show({get when(){return shown.value;},children:()=>Dialog({defaultOpen:true,get children(){return Dialog.Portal({children:[Dialog.Popup({id:'content',children:Button({id:'in',children:'in'})})]});}})})]);
 t.find('button',{id:'before'}).focus();shown.value=true;
 assert.equal(active(t),nodeOf(t,'view',{id:'in'}).id);
 shown.value=false;await t.settle();assert.equal(active(t),nodeOf(t,'view',{id:'before'}).id);
 t.dispose();
});
