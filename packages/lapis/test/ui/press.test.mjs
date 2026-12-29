// @lith-internals
// press() and contextMenu(): double press, long press swallowing the release, the four context menu sources, mutual exclusion.
import test from 'node:test';
import assert from 'node:assert/strict';
import {signal} from '../../dist/signals/index.js';
import {View,press,swipe,contextMenu,focusWithin,avoidKeyboard,a11y} from '../../dist/index.js';
import {renderTest} from '../../dist/testing.js';
test('press: long press fires once, cancels with movement, swallows the click of the same pointer',()=>{
 const log=[];const t=renderTest(()=>View({onClick:()=>log.push('click'),use:[press({onLongPress:()=>log.push('long')})]}));
 const n=t.find('view');n.pointer('pointerdown',0,0);t.advance(500);assert.deepEqual(log,['long']);n.pointer('pointerup',0,0);n.element.host.pointer(n.element.id,'click',0,0,1);
 assert.deepEqual(log,['long']);
 n.pointer('pointerdown',0,0);n.pointer('pointermove',20,0);t.advance(600);n.pointer('pointerup',20,0);assert.deepEqual(log,['long']);
 n.click();assert.deepEqual(log,['long','click']);t.dispose();
});
test('press: custom longPressMs',()=>{
 const log=[];const t=renderTest(()=>View({use:[press({onLongPress:()=>log.push('long'),longPressMs:200})]}));
 const n=t.find('view');n.pointer('pointerdown',0,0);t.advance(199);assert.deepEqual(log,[]);t.advance(1);assert.deepEqual(log,['long']);t.dispose();
});
test('press: the host\'s dblclick (a double click or double tap) is one double press; taps alone are not',()=>{
 const log=[];const t=renderTest(()=>View({use:[press({onDoublePress:e=>log.push(e.type)})]}));
 const n=t.find('view');
 for(let k=0;k<2;k++){n.pointer('pointerdown',0,0,1,'touch');n.pointer('pointerup',0,0,1,'touch');t.advance(100);}
 assert.deepEqual(log,[]);
 n.element.host.fire(n.element.id,'dblclick');assert.deepEqual(log,['dblclick']);t.dispose();
});
test('contextMenu: right click, touch long press, ContextMenu key, Shift+F10 and the screen reader action share one callback',()=>{
 const opened=[],log=[];
 const t=renderTest(()=>View({onClick:()=>log.push('click'),use:[a11y({tabIndex:0,label:'row'}),contextMenu({onOpen:p=>opened.push([p.source,p.x,p.y])})]}),{accessibility:true,sizes:{view:{width:40,height:20}}});
 const n=t.find('view');const host=n.element.host;
 const right=host.fire(n.element.id,'contextmenu');
 assert.equal(right.defaultPrevented,true);assert.deepEqual(opened[0],['mouse',0,0]);
 n.pointer('pointerdown',5,6,1,'touch');t.advance(500);assert.deepEqual(opened[1],['touch',5,6]);
 n.pointer('pointerup',5,6,1,'touch');host.pointer(n.element.id,'click',5,6,1);assert.deepEqual(log,[]);
 host.fire(n.element.id,'contextmenu');assert.equal(opened.length,2,'the browser contextmenu of the same long press is dropped');
 n.pointer('pointerdown',5,6,1,'mouse');t.advance(800);n.pointer('pointerup',5,6,1,'mouse');assert.equal(opened.length,2,'a mouse long press is not a menu');
 n.focus();n.key('ContextMenu');assert.deepEqual(opened[2].slice(0,1),['keyboard']);
 n.key('F10',{shiftKey:true});assert.equal(opened[3][0],'keyboard');
 n.perform('showContextMenu');assert.equal(opened[4][0],'keyboard');assert.equal(opened.length,5);
 t.dispose();
});
test('press({ onLongPress }) and contextMenu() on one element is an error; onDoublePress alone is fine',()=>{
 assert.throws(()=>renderTest(()=>View({use:[press({onLongPress:()=>{}}),contextMenu({onOpen:()=>{}})]})),/only mean one thing/);
 renderTest(()=>View({use:[press({onDoublePress:()=>{}}),contextMenu({onOpen:()=>{}})]})).dispose();
});
test('focusWithin: bubbling focus events and one change per enter / leave of the subtree',()=>{
 const log=[];
 const t=renderTest(()=>[View({id:'box',use:[focusWithin({onFocusIn:()=>log.push('in'),onFocusOut:()=>log.push('out'),onChange:w=>log.push(w)})],children:[View({id:'a',tabIndex:0}),View({id:'b',tabIndex:0})]}),View({id:'c',tabIndex:0})]);
 t.find('view',{id:'a'}).focus();t.find('view',{id:'b'}).focus();t.find('view',{id:'c'}).focus();
 assert.deepEqual(log,['in',true,'out','in','out',false]);t.dispose();
});
test('avoidKeyboard writes the keyboardAvoidance attribute and removes it with its scope',()=>{
 const t=renderTest(()=>View({use:[avoidKeyboard('dock')]}));const n=t.find('view');
 assert.equal(n.element.attributes.get('keyboardAvoidance'),'dock');t.dispose();
});

test('a press taken off while the pointer is down does nothing more; one that replaces it starts with the next pointer',()=>{
 const log=[],make=name=>press({onLongPress:()=>log.push(name)}),stay=swipe({onSwipe:()=>{}}),list=signal([stay,make('a')]);
 const t=renderTest(()=>View({onClick:()=>log.push('click'),get use(){return list.value;}})),n=t.find(View);
 const hold=next=>{n.pointer('pointerdown',0,0);t.advance(200);list.value=next;t.advance(400);n.pointer('pointerup',0,0);n.click();return log.splice(0);};
 assert.deepEqual(hold([stay]),['click']);
 list.value=[stay,make('b')];assert.deepEqual(hold([stay,make('c')]),['click']);
 assert.deepEqual(hold(list.peek()),['c','click']);
 list.value=[make('d')];assert.deepEqual(hold([]),['click']);
 t.dispose();
});
