// @lith-internals
// @lapisui/primitives on the testing host: Menu (items, checkbox / radio items, sub menus), tooltip, toast / Toaster.
import test from 'node:test';import assert from 'node:assert/strict';
import { View, Text, contextMenu } from '../../dist/index.js';
import { Button } from '../../../lapis-primitives/dist/components/index.js';
import {renderTest} from '../../dist/testing.js';
import {signal} from '../../dist/signals/index.js';
import {Menu,Popover,tooltip,toasts,Toaster} from '../../../lapis-primitives/dist/components/index.js';

const active=t=>t.window.root.host.active;
const item=(t,text)=>t.find(View,{text});
const focusedText=t=>{const id=active(t);return id===null?null:t.window.root.host.text(id);};

function menuApp(extra={}){
 const log=[];
 const checked=signal(true),radio=signal('a');
 const t=renderTest(()=>[Button({id:'elsewhere',children:'elsewhere'}),Menu(Object.defineProperties({onOpenChange:v=>log.push('open '+v),get children(){return [
  Menu.Trigger({id:'trigger',children:'Actions'}),
  Menu.Content({id:'menu',children:[
   Menu.Label({children:'File'}),
   Menu.Item({onSelect:()=>log.push('new'),children:'New'}),
   Menu.Item({disabled:true,onSelect:()=>log.push('never'),children:'Disabled'}),
   Menu.Item({textValue:'copy',onSelect:e=>{log.push('copy');e.preventDefault();},children:[Text({children:'Copy'})]}),
   Menu.Separator({id:'sep'}),
   Menu.CheckboxItem({get checked(){return checked.value;},onCheckedChange:v=>{log.push('checked '+v);checked.value=v;},children:['Wrap',Menu.ItemIndicator({id:'wrap-on'})]}),
   Menu.RadioGroup({get value(){return radio.value;},onValueChange:v=>{log.push('radio '+v);radio.value=v;},children:[Menu.RadioItem({value:'a',children:['Alpha',Menu.ItemIndicator({id:'a-on'})]}),Menu.RadioItem({value:'b',children:['Beta',Menu.ItemIndicator({id:'b-on'})]})]}),
   Menu.Sub({get children(){return [Menu.SubTrigger({children:'More'}),Menu.SubContent({id:'sub',children:[Menu.Item({onSelect:()=>log.push('deep'),children:'Deep'}),Menu.Item({children:'Deeper'})]})];}}),
   Menu.Item({onSelect:()=>log.push('cut'),children:'Cut'}),
  ]}),
 ];}},Object.getOwnPropertyDescriptors(extra)))]);
 return {t,log,checked};
}

test('a touch menu without a browser echo cannot suppress Shift+F10',()=>{
 const opened=[];
 const t=renderTest(()=>View({use:contextMenu({onOpen:p=>opened.push(p.source)})}));
 const n=t.find('view');
 n.pointer('pointerdown',5,6,1,'touch');t.advance(500);n.pointer('pointerup',5,6,1,'touch');
 n.key('F10',{shiftKey:true});assert.deepEqual(opened,['touch','keyboard']);t.dispose();
});

test('Menu: keyboard opening, roving focus with wrap and disabled items skipped, Home / End, typeahead, Enter selects and closes',()=>{
 const {t,log}=menuApp();
 const trigger=t.find('view',{id:'trigger'});
 assert.equal(trigger.element.attributes.get('aria-haspopup'),'menu');
 trigger.focus();trigger.key('ArrowDown');
 const menu=t.find(View,{id:'menu'}).element;
 assert.equal(menu.attributes.get('role'),'menu');assert.equal(menu.attributes.get('aria-orientation'),'vertical');
 assert.equal(trigger.element.attributes.get('aria-controls'),'menu');assert.equal(t.window.root.host.anchors.get(menu.id).placement.side,'bottom');
 assert.equal(focusedText(t),'New');assert.equal(item(t,'New').element.attributes.get('data-highlighted'),'');
 assert.equal(item(t,'New').element.attributes.get('role'),'menuitem');assert.equal(item(t,'New').element.attributes.get('tabIndex'),'-1');
 assert.equal(item(t,'Disabled').element.attributes.get('aria-disabled'),'true');assert.equal(item(t,'Disabled').element.attributes.get('data-disabled'),'');
 item(t,'New').key('ArrowDown');assert.equal(focusedText(t),'Copy');assert.equal(item(t,'New').element.attributes.has('data-highlighted'),false);
 item(t,'Copy').key('End');assert.equal(focusedText(t),'Cut');
 item(t,'Cut').key('ArrowDown');assert.equal(focusedText(t),'New');
 item(t,'New').key('ArrowUp');assert.equal(focusedText(t),'Cut');
 item(t,'Cut').key('Home');assert.equal(focusedText(t),'New');
 // typeahead: "c" → Copy, again → the next item starting with c (Cut), "w" → Wrap
 item(t,'New').key('c');assert.equal(focusedText(t),'Copy');
 item(t,'Copy').key('c');assert.equal(focusedText(t),'Cut');
 t.advance(600);item(t,'Cut').key('w');assert.equal(focusedText(t),'Wrap');
 t.advance(600);item(t,'Wrap').key('z');assert.equal(focusedText(t),'Wrap');t.advance(600);item(t,'Wrap').key('a');assert.equal(focusedText(t),'Alpha');
 // Enter on a preventDefault item keeps the menu open; Space on a normal item selects and closes, focus back on the trigger
 t.advance(600);item(t,'Alpha').key('Home');item(t,'New').key('ArrowDown');item(t,'Copy').key('Enter');
 assert.deepEqual(log,['open true','copy']);
 item(t,'Copy').key('ArrowUp');item(t,'New').key(' ');
 assert.deepEqual(log,['open true','copy','new','open false']);
 assert.equal(t.findAll(View,{id:'menu'}).length,0);assert.equal(active(t),trigger.element.id);
 // ArrowUp opens on the last item
 trigger.key('ArrowUp');assert.equal(focusedText(t),'Cut');
 item(t,'Cut').key('Tab');assert.equal(t.findAll(View,{id:'menu'}).length,0);assert.equal(active(t),trigger.element.id);
 t.dispose();
});

test('Menu: clicks, hover highlight, outside press, Escape, checkbox and radio items with indicators',()=>{
 const {t,log,checked}=menuApp();
 t.find('view',{id:'trigger'}).click();
 assert.equal(active(t),t.find(View,{id:'menu'}).element.id);
 item(t,'Copy').pointer('pointerenter',0,0);assert.equal(focusedText(t),'Copy');
 item(t,'Disabled').pointer('pointerenter',0,0);assert.equal(focusedText(t),'Copy');
 item(t,'Disabled').click();assert.deepEqual(log,['open true']);
 assert.equal(t.find(View,{id:'sep'}).element.attributes.get('role'),'separator');
 const wrap=item(t,'Wrap').element;
 assert.deepEqual([wrap.attributes.get('role'),wrap.attributes.get('aria-checked'),wrap.attributes.get('data-state')],['menuitemcheckbox','true','checked']);
 assert.equal(t.findAll(View,{id:'wrap-on'}).length,1);
 item(t,'Wrap').click();assert.deepEqual(log.slice(1),['checked false','open false']);assert.equal(checked.value,false);
 t.find('view',{id:'trigger'}).click();
 assert.equal(item(t,'Wrap').element.attributes.get('aria-checked'),'false');assert.equal(t.findAll(View,{id:'wrap-on'}).length,0);
 assert.deepEqual(['Alpha','Beta'].map(n=>item(t,n).element.attributes.get('aria-checked')),['true','false']);
 assert.equal(item(t,'Beta').element.attributes.get('role'),'menuitemradio');
 item(t,'Beta').click();assert.deepEqual(log.slice(3),['open true','radio b','open false']);
 t.find('view',{id:'trigger'}).click();
 assert.deepEqual(['Alpha','Beta'].map(n=>item(t,n).element.attributes.get('data-state')),['unchecked','checked']);
 assert.deepEqual([t.findAll(View,{id:'a-on'}).length,t.findAll(View,{id:'b-on'}).length],[0,1]);
 // the trigger toggles; outside press and Escape close
 t.find('view',{id:'trigger'}).click();assert.equal(t.findAll(View,{id:'menu'}).length,0);
 t.find('view',{id:'trigger'}).click();t.find('view',{id:'elsewhere'}).click();assert.equal(t.findAll(View,{id:'menu'}).length,0);
 t.find('view',{id:'trigger'}).click();item(t,'New').key('Escape');assert.equal(t.findAll(View,{id:'menu'}).length,0);
 t.dispose();
});

test('Menu sub menus: ArrowRight / Enter open with focus inside, ArrowLeft and Escape close only the sub, selecting closes all',()=>{
 const {t,log}=menuApp();
 const host=t.window.root.host;
 t.find('view',{id:'trigger'}).focus();t.find('view',{id:'trigger'}).key('Enter');
 item(t,'New').key('End');item(t,'Cut').key('ArrowUp');assert.equal(focusedText(t),'More');
 const more=item(t,'More').element;
 assert.deepEqual([more.attributes.get('aria-haspopup'),more.attributes.get('aria-expanded')],['menu','false']);
 item(t,'More').key('ArrowRight');
 const sub=t.find(View,{id:'sub'}).element;
 assert.equal(focusedText(t),'Deep');assert.equal(more.attributes.get('aria-expanded'),'true');assert.equal(more.attributes.get('aria-controls'),'sub');
 assert.deepEqual(host.anchors.get(sub.id),{target:more.id,placement:{side:'right',align:'start',offset:4,padding:8,flip:true,shift:true}});
 assert.equal(sub.attributes.get('data-side'),'right');
 host.placeOn(sub.id,'left');assert.equal(sub.attributes.get('data-side'),'left');
 item(t,'Deep').key('ArrowDown');assert.equal(focusedText(t),'Deeper');
 item(t,'Deeper').key('ArrowLeft');assert.equal(t.findAll(View,{id:'sub'}).length,0);assert.equal(focusedText(t),'More');assert.equal(t.findAll(View,{id:'menu'}).length,1);
 item(t,'More').key('Enter');assert.equal(focusedText(t),'Deep');
 item(t,'Deep').key('Escape');assert.equal(t.findAll(View,{id:'sub'}).length,0);assert.equal(focusedText(t),'More');assert.equal(t.findAll(View,{id:'menu'}).length,1);
 item(t,'More').click();assert.equal(focusedText(t),'Deep');
 // a press in the parent menu closes the sub only
 t.find(View,{id:'menu'}).click();assert.equal(t.findAll(View,{id:'sub'}).length,0);assert.equal(t.findAll(View,{id:'menu'}).length,1);
 // hover opens without moving focus; selecting in the sub closes everything and focus returns to the trigger
 item(t,'Cut').focus();item(t,'More').pointer('pointerenter',0,0);assert.equal(t.findAll(View,{id:'sub'}).length,1);assert.equal(focusedText(t),'More');
 item(t,'Deep').click();
 assert.deepEqual(log,['open true','deep','open false']);assert.equal(t.findAll(View,{id:'sub'}).length+t.findAll(View,{id:'menu'}).length,0);
 assert.equal(active(t),t.find('view',{id:'trigger'}).element.id);
 // items outside a content are errors
 assert.throws(()=>renderTest(()=>Menu({children:Menu.Item({children:'x'})})),/Menu items must be inside <Menu\.Content> or <Menu\.SubContent>/);
 assert.throws(()=>renderTest(()=>Menu.Trigger({children:'x'})),/Menu\.Trigger must be inside <Menu>/);
 t.dispose();
});

test('Menu controlled open: the trigger asks, the owner decides',()=>{
 const open=signal(false);
 const {t,log}=menuApp({get open(){return open.value;}});
 t.find('view',{id:'trigger'}).click();assert.deepEqual(log,['open true']);assert.equal(t.findAll(View,{id:'menu'}).length,0);
 open.value=true;assert.equal(t.findAll(View,{id:'menu'}).length,1);
 item(t,'New').click();assert.deepEqual(log,['open true','new','open false']);assert.equal(t.findAll(View,{id:'menu'}).length,1);
 open.value=false;t.dispose();
});

test('tooltip: hover after the delay, focus at once, hidden on leave / blur / press / Escape; aria-describedby while shown',()=>{
 const t=renderTest(()=>[Button({id:'save',use:tooltip('Save the file',{class:'tip'}),children:'Save'}),Button({id:'now',use:tooltip(()=>Text({children:'Now'}),{delay:0,placement:'bottom'}),children:'Now?'})]);
 const host=t.window.root.host,save=t.find('view',{id:'save'}),tip=()=>t.findAll(View).filter(v=>v.element.attributes.get('role')==='tooltip');
 save.pointer('pointerenter',0,0);t.advance(699);assert.equal(tip().length,0);
 t.advance(1);assert.equal(tip().length,1);
 const shown=tip()[0].element;
 assert.equal(shown.text,undefined);assert.equal(tip()[0].text,'Save the file');assert.equal(shown.attributes.get('class'),'tip');
 assert.equal(save.element.attributes.get('aria-describedby'),shown.attributes.get('id'));assert.equal(shown.hitThrough,true);
 assert.deepEqual([shown.attributes.get('data-side'),host.anchors.get(shown.id).placement.side,host.anchors.get(shown.id).target],['top','top',save.element.id]);
 host.placeOn(shown.id,'bottom');assert.equal(shown.attributes.get('data-side'),'bottom');
 save.pointer('pointerleave',0,0);assert.equal(tip().length,0);assert.equal(save.element.attributes.has('aria-describedby'),false);
 save.pointer('pointerenter',0,0);save.pointer('pointerleave',0,0);t.advance(1000);assert.equal(tip().length,0);
 save.focus();assert.equal(tip().length,1);save.key('Escape');assert.equal(tip().length,0);
 save.blur();save.focus();save.blur();assert.equal(tip().length,0);
 save.pointer('pointerenter',0,0);t.advance(700);save.pointer('pointerdown',0,0);assert.equal(tip().length,0);
 const now=t.find('view',{id:'now'});now.pointer('pointerenter',0,0);assert.equal(tip().length,1);assert.equal(tip()[0].text,'Now');
 assert.equal(host.anchors.get(tip()[0].element.id).placement.side,'bottom');
 t.dispose();
});

test('toast / Toaster: topLayer region, newest max shown, timers with pause, action and close buttons, presses do not dismiss menus',()=>{
 let toast;
 const actions=[];
 const t=renderTest(()=>[Popover({defaultOpen:true,get children(){return [Popover.Trigger({children:'p'}),Popover.Content({id:'pop',children:'pop'})];}}),(toast=toasts(),Toaster({id:'toasts',max:2,duration:1000,position:'top-center',classes:{toast:'toast',close:'x'}}))]);
 const host=t.window.root.host,region=t.find(View,{id:'toasts'}).element;
 assert.equal(region.attributes.get('role'),'region');assert.equal(region.attributes.get('aria-label'),'Notifications');assert.equal(region.attributes.get('data-position'),'top-center');
 assert.ok(t.window.topLayer.contains(region));
 const one=toast.show('One');toast.show('Two',{description:'second',action:{label:'Undo',onClick:()=>actions.push('undo')}});toast.show('Three',{duration:Infinity});
 const shown=()=>t.findAll(View).filter(v=>v.element.attributes.get('role')==='status').map(v=>v.element);
 assert.deepEqual(shown().map(n=>host.text(n.id).split('×')[0]),['TwosecondUndo','Three']);
 assert.equal(shown()[0].attributes.get('aria-live'),'polite');assert.equal(shown()[0].attributes.get('class'),'toast');
 assert.equal(toast.list().length,3);
 // replacing by id, dismissing by handle
 toast.show('Three again',{id:toast.list()[2].id,duration:Infinity});assert.equal(toast.list().length,3);
 one.dismiss();assert.deepEqual(toast.list().map(r=>r.message),['Two','Three again']);
 // a press in the Toaster does not close the popover
 t.find('view',{text:'Undo'}).click();assert.deepEqual(actions,['undo']);assert.equal(t.findAll(View,{id:'pop'}).length,1);
 assert.deepEqual(toast.list().map(r=>r.message),['Three again']);
 toast.show('Four');
 t.find(View,{id:'toasts'}).pointer('pointerenter',0,0);t.advance(5000);assert.equal(toast.list().length,2);
 t.find(View,{id:'toasts'}).pointer('pointerleave',0,0);t.advance(999);assert.equal(toast.list().length,2);t.advance(1);
 assert.deepEqual(toast.list().map(r=>r.message),['Three again']);
 t.findAll('button').find(b=>b.element.attributes.get('aria-label')==='Close').click();assert.equal(toast.list().length,0);
 toast.show('Kept',{action:{label:'Keep',onClick:e=>e.preventDefault()}});t.find('view',{text:'Keep'}).click();assert.equal(toast.list().length,1);
 toast.dismiss(toast.list()[0].id);assert.equal(toast.list().length,0);
 toast.show('Last');t.dispose();assert.equal(toast.list().length,1);toast.dismiss();
});
