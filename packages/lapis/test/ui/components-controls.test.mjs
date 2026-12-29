// @lith-internals
// @lapisui/primitives on the testing host: Checkbox, Switch, RadioGroup, Tabs, Collapsible, Separator.
import test from 'node:test';import assert from 'node:assert/strict';
import { View, Text, Input, Show } from '../../dist/index.js';
import { Button } from '../../../lapis-primitives/dist/components/index.js';
import {renderTest} from '../../dist/testing.js';
import {signal} from '../../dist/signals/index.js';
import {Checkbox,Switch,RadioGroup,Tabs,Collapsible,Separator,Dialog,focusTrap} from '../../../lapis-primitives/dist/components/index.js';

test('parts run the user\'s handlers first; preventDefault() there skips the component\'s; a trap with nothing tabbable keeps Tab',()=>{
 const log=[];
 const t=renderTest(()=>[Checkbox({id:'c',htmlAttributes:[['data-test',()=>'x'],['data-state',()=>'ignored']],onClick:e=>{log.push('user');e.preventDefault();}}),Switch({id:'s',onKeyDown:()=>log.push('key')}),View({id:'free',use:focusTrap({restoreFocus:false})})]);
 t.find('view',{id:'c'}).click();assert.deepEqual(['aria-checked','data-test'].map(n=>t.find('view',{id:'c'}).element.attributes.get(n)),['false','x']);
 t.find('view',{id:'s'}).key(' ');assert.equal(t.find('view',{id:'s'}).element.attributes.get('aria-checked'),'true');t.dispose();
 const d=renderTest(()=>Dialog({defaultOpen:true,get children(){return Dialog.Portal({children:[Dialog.Popup({id:'empty',onKeyDown:e=>log.push('dialog '+e.key),children:Text({children:'nothing to focus'})})]});}}));
 const host=d.window.root.host;
 assert.equal(host.active,d.find(View,{id:'empty'}).element.id);
 d.find(View,{id:'empty'}).key('Tab');assert.equal(host.active,d.find(View,{id:'empty'}).element.id);
 assert.deepEqual(log,['user','key','dialog Tab']);
 d.dispose();
});

const attrs=(node,...names)=>names.map(n=>node.element.attributes.get(n));
const active=t=>t.window.root.host.active;

test('Checkbox: uncontrolled toggling by click and Space (Enter ignored), indeterminate, indicator, disabled, controlled',()=>{
 const log=[],controlled=signal('indeterminate');
 const t=renderTest(()=>[
  Checkbox({id:'a',required:true,onCheckedChange:v=>log.push('a '+v),children:[Checkbox.Indicator({id:'a-on'})]}),
  Checkbox({id:'b',defaultChecked:'indeterminate',children:Checkbox.Indicator({id:'b-on'})}),
  Checkbox({id:'c',disabled:true,defaultChecked:true}),
  Checkbox({id:'d',get checked(){return controlled.value;},onCheckedChange:v=>log.push('d '+v)}),
 ]);
 const a=t.find('view',{id:'a'});
 assert.deepEqual(attrs(a,'role','aria-checked','aria-required','data-state'),['checkbox','false','true','unchecked']);
 assert.equal(t.findAll(View,{id:'a-on'}).length,0);
 a.click();assert.deepEqual(attrs(a,'aria-checked','data-state'),['true','checked']);assert.equal(t.find(View,{id:'a-on'}).element.attributes.get('data-state'),'checked');
 a.key('Enter');assert.equal(attrs(a,'aria-checked')[0],'true');
 a.key(' ');assert.equal(attrs(a,'aria-checked')[0],'false');assert.deepEqual(log,['a true','a false']);
 const b=t.find('view',{id:'b'});
 assert.deepEqual(attrs(b,'aria-checked','data-state'),['mixed','indeterminate']);assert.equal(t.find(View,{id:'b-on'}).element.attributes.get('data-state'),'indeterminate');
 b.click();assert.equal(attrs(b,'aria-checked')[0],'true');
 const c=t.find('view',{id:'c'});
 assert.deepEqual(attrs(c,'disabled','data-disabled','aria-checked'),['true','','true'].map((v,i)=>i===0?c.element.attributes.get('disabled'):v));
 c.click();c.key(' ');assert.equal(attrs(c,'aria-checked')[0],'true');
 const d=t.find('view',{id:'d'});
 d.click();assert.deepEqual(log.slice(2),['d true']);assert.equal(attrs(d,'aria-checked')[0],'mixed');
 controlled.value=false;assert.equal(attrs(d,'aria-checked')[0],'false');
 d.click();assert.deepEqual(log.slice(3),['d true']);
 assert.throws(()=>renderTest(()=>Checkbox.Indicator({})),/Checkbox\.Indicator must be inside <Checkbox>/);
 t.dispose();
});

test('Switch: click, Space and Enter toggle; thumb follows; controlled and disabled',()=>{
 const log=[],on=signal(true);
 const t=renderTest(()=>[Switch({id:'s',onCheckedChange:v=>log.push(v),children:Switch.Thumb({id:'thumb'})}),Switch({id:'c',get checked(){return on.value;},onCheckedChange:v=>log.push('c '+v)}),Switch({id:'off',disabled:true})]);
 const s=t.find('view',{id:'s'});
 assert.deepEqual(attrs(s,'role','aria-checked','data-state'),['switch','false','unchecked']);
 s.click();assert.deepEqual([attrs(s,'aria-checked')[0],t.find(View,{id:'thumb'}).element.attributes.get('data-state')],['true','checked']);
 s.key(' ');s.key('Enter');assert.deepEqual(log,[true,false,true]);
 const c=t.find('view',{id:'c'});c.key('Enter');assert.deepEqual(log.slice(3),['c false']);assert.equal(attrs(c,'aria-checked')[0],'true');
 on.value=false;assert.equal(attrs(c,'data-state')[0],'unchecked');
 const off=t.find('view',{id:'off'});off.click();assert.deepEqual(attrs(off,'aria-checked','data-disabled'),['false','']);
 assert.throws(()=>renderTest(()=>Switch.Thumb({})),/Switch\.Thumb must be inside <Switch>/);
 t.dispose();
});

test('RadioGroup: one Tab stop (checked, else first enabled), arrows move and check with wrap, disabled items skipped, Space checks',()=>{
 const log=[];
 const t=renderTest(()=>[Button({id:'before',children:'before'}),RadioGroup({id:'g',required:true,orientation:'vertical',onValueChange:v=>log.push(v),children:[
  RadioGroup.Item({id:'x',value:'x',disabled:true,children:'X'}),
  RadioGroup.Item({id:'a',value:'a',children:['A',RadioGroup.Indicator({id:'a-on'})]}),
  RadioGroup.Item({id:'b',value:'b',children:'B'}),
  RadioGroup.Item({id:'c',value:'c',children:'C'}),
 ]}),Button({id:'after',children:'after'})]);
 const g=t.find(View,{id:'g'}),item=id=>t.find('view',{id});
 assert.deepEqual(attrs(g,'role','aria-orientation','aria-required'),['radiogroup','vertical','true']);
 assert.deepEqual(['x','a','b','c'].map(id=>attrs(item(id),'tabIndex')[0]),['-1','0','-1','-1']);
 assert.deepEqual(attrs(item('a'),'role','aria-checked','data-state'),['radio','false','unchecked']);
 // Tab from before enters at the first enabled item, Tab again leaves the group
 t.find('view',{id:'before'}).focus();t.find('view',{id:'before'}).key('Tab');assert.equal(active(t),item('a').element.id);
 item('a').key('Tab');assert.equal(active(t),t.find('view',{id:'after'}).element.id);
 item('a').focus();item('a').key(' ');assert.deepEqual(log,['a']);assert.equal(t.find(View,{id:'a-on'}).element.attributes.get('data-state'),'checked');
 item('a').key('ArrowDown');assert.equal(active(t),item('b').element.id);assert.deepEqual(log,['a','b']);
 assert.deepEqual(['a','b'].map(id=>attrs(item(id),'tabIndex','aria-checked').join()),['-1,false','0,true']);
 assert.equal(t.findAll(View,{id:'a-on'}).length,0);
 item('b').key('ArrowRight');assert.equal(active(t),item('b').element.id);item('b').key('ArrowDown');item('c').key('ArrowDown');assert.equal(active(t),item('a').element.id);assert.deepEqual(log,['a','b','c','a']);
 item('a').key('ArrowUp');assert.equal(active(t),item('c').element.id);
 item('c').key('Enter');assert.deepEqual(log,['a','b','c','a','c']);
 item('x').click();assert.equal(log.length,5);
 item('b').click();assert.deepEqual(log.slice(5),['b']);
 // after leaving, Shift+Tab back into the group lands on the checked item
 t.find('view',{id:'after'}).focus();t.find('view',{id:'after'}).key('Tab',{shiftKey:true});assert.equal(active(t),item('b').element.id);
 assert.throws(()=>renderTest(()=>RadioGroup.Item({value:'x'})),/RadioGroup\.Item must be inside <RadioGroup>/);
 t.dispose();
});

test('Tabs and RadioGroup: one item is a Tab stop whatever is chosen, removed or disabled',()=>{
 const off=signal(false),gone=signal(false);
 const t=renderTest(()=>[Button({id:'before',children:'before'}),
  Tabs({activationMode:'manual',children:Tabs.List({children:[Tabs.Trigger({id:'n',value:'n',disabled:true}),Tabs.Trigger({id:'a',value:'a'}),Tabs.Trigger({id:'b',value:'b'})]})}),
  Tabs({defaultValue:'d',children:Tabs.List({children:[Tabs.Trigger({id:'c',value:'c'}),Show({get when(){return !gone.value;},children:()=>Tabs.Trigger({id:'d',value:'d',get disabled(){return off.value;}})})]})}),
  RadioGroup({defaultValue:'y',children:[RadioGroup.Item({id:'x',value:'x'}),RadioGroup.Item({id:'y',value:'y',get disabled(){return off.value;}})]}),
 ]);
 const stops=(...ids)=>ids.filter(id=>attrs(t.find('view',{id}),'tabIndex')[0]==='0');
 assert.deepEqual(stops('n','a','b'),['a']);
 const before=t.find('view',{id:'before'}),a=t.find('view',{id:'a'}),b=t.find('view',{id:'b'});
 before.focus();before.key('Tab');assert.equal(active(t),a.element.id);
 assert.equal(attrs(a,'aria-selected')[0],'false');
 a.key('ArrowRight');assert.equal(active(t),b.element.id);b.key('Enter');
 assert.deepEqual([attrs(b,'aria-selected')[0],stops('n','a','b')],['true',['b']]);
 assert.deepEqual([stops('c','d'),stops('x','y')],[['d'],['y']]);
 off.value=true;assert.deepEqual([stops('c','d'),stops('x','y')],[['c'],['x']]);
 off.value=false;assert.deepEqual([stops('c','d'),stops('x','y')],[['d'],['y']]);
 gone.value=true;assert.deepEqual(stops('c'),['c']);
 t.dispose();
});

test('RadioGroup controlled, disabled group and no wrap',()=>{
 const value=signal('a'),log=[];
 const t=renderTest(()=>[RadioGroup({get value(){return value.value;},loop:false,onValueChange:v=>log.push(v),children:[RadioGroup.Item({id:'a',value:'a'}),RadioGroup.Item({id:'b',value:'b'})]}),
  RadioGroup({id:'dis',disabled:true,defaultValue:'q',children:[RadioGroup.Item({id:'q',value:'q'})]})]);
 const a=t.find('view',{id:'a'}),b=t.find('view',{id:'b'});
 a.focus();a.key('ArrowUp');assert.equal(active(t),a.element.id);assert.deepEqual(log,[]);
 a.key('ArrowDown');assert.equal(active(t),b.element.id);assert.deepEqual(log,['b']);assert.equal(attrs(a,'aria-checked')[0],'true');
 b.key('ArrowDown');assert.equal(active(t),b.element.id);
 value.value='b';assert.deepEqual([attrs(a,'aria-checked')[0],attrs(b,'aria-checked')[0]],['false','true']);
 assert.deepEqual(attrs(t.find(View,{id:'dis'}),'aria-disabled','data-disabled'),['true','']);assert.equal(attrs(t.find('view',{id:'q'}),'data-disabled')[0],'');
 t.dispose();
});

test('Tabs: tablist roving with automatic activation, manual activation, vertical orientation, keepMounted panels keep their state',()=>{
 const log=[];
 const t=renderTest(()=>Tabs({id:'tabs',defaultValue:'one',onValueChange:v=>log.push(v),children:[
  Tabs.List({id:'list',children:[Tabs.Trigger({value:'one',children:'One'}),Tabs.Trigger({value:'two',disabled:true,children:'Two'}),Tabs.Trigger({id:'my-three',value:'three',children:'Three'})]}),
  Tabs.Content({value:'one',children:Text({children:'first'})}),
  Tabs.Content({value:'two',children:'second'}),
  Tabs.Content({id:'panel-three',value:'three',keepMounted:true,children:Input({id:'field'})}),
 ]}));
 const tab=text=>t.find('view',{text}),panels=()=>t.findAll(View).filter(v=>v.element.attributes.get('role')==='tabpanel');
 assert.deepEqual(attrs(t.find(View,{id:'list'}),'role','aria-orientation'),['tablist','horizontal']);
 assert.equal(attrs(t.find(View,{id:'tabs'}),'data-orientation')[0],'horizontal');
 assert.deepEqual(attrs(tab('One'),'role','aria-selected','tabIndex','data-state'),['tab','true','0','active']);
 assert.deepEqual(attrs(tab('Three'),'aria-selected','tabIndex','aria-controls'),['false','-1','panel-three']);
 assert.equal(panels().length,2);
 const [first,three]=panels();
 assert.equal(attrs(first,'aria-labelledby')[0],tab('One').element.attributes.get('id'));assert.equal(attrs(tab('One'),'aria-controls')[0],first.element.attributes.get('id'));
 assert.deepEqual(attrs(three,'id','aria-labelledby','data-state'),['panel-three','my-three','inactive']);assert.ok(three.element.attributes.has('hidden'));
 tab('One').focus();tab('One').key('ArrowRight');assert.equal(active(t),tab('Three').element.id);assert.deepEqual(log,['three']);
 assert.equal(panels().length,1);assert.equal(three.element.attributes.has('hidden'),false);assert.equal(attrs(three,'data-state')[0],'active');
 t.find(Input,{id:'field'}).type('kept');
 tab('Three').key('Home');assert.deepEqual(log,['three','one']);assert.equal(panels().length,2);
 tab('One').key('ArrowLeft');assert.equal(t.find(Input,{id:'field'}).element.value,'kept');
 tab('Two').click();assert.deepEqual(log,['three','one','three']);
 t.dispose();
 const value=signal('a'),seen=[];
 const m=renderTest(()=>Tabs({get value(){return value.value;},orientation:'vertical',activationMode:'manual',onValueChange:v=>seen.push(v),children:[
  Tabs.List({id:'list',loop:false,children:[Tabs.Trigger({value:'a',children:'A'}),Tabs.Trigger({value:'b',children:'B'})]}),
  Tabs.Content({value:'a',children:'pa'}),Tabs.Content({value:'b',children:'pb'}),
 ]}));
 assert.equal(attrs(m.find(View,{id:'list'}),'aria-orientation')[0],'vertical');
 m.find('view',{text:'A'}).focus();m.find('view',{text:'A'}).key('ArrowRight');assert.equal(m.window.root.host.active,m.find('view',{text:'A'}).element.id);
 m.find('view',{text:'A'}).key('ArrowDown');assert.equal(m.window.root.host.active,m.find('view',{text:'B'}).element.id);assert.deepEqual(seen,[]);
 m.find('view',{text:'B'}).key('ArrowDown');assert.equal(m.window.root.host.active,m.find('view',{text:'B'}).element.id);
 m.find('view',{text:'B'}).key('Enter');assert.deepEqual(seen,['b']);assert.equal(attrs(m.find('view',{text:'B'}),'aria-selected')[0],'false');
 value.value='b';assert.equal(attrs(m.find('view',{text:'B'}),'aria-selected')[0],'true');
 m.find('view',{text:'A'}).key(' ');assert.deepEqual(seen,['b','a']);
 assert.throws(()=>renderTest(()=>Tabs.Trigger({value:'x'})),/Tabs\.Trigger must be inside <Tabs>/);
 m.dispose();
});

test('Collapsible: trigger toggles the content, aria-expanded / aria-controls, keepMounted, controlled, disabled; Separator roles',()=>{
 const log=[];
 const t=renderTest(()=>[Collapsible({id:'c',onOpenChange:v=>log.push(v),children:[Collapsible.Trigger({id:'t',children:'toggle'}),Collapsible.Content({id:'body',children:'body'})]}),
  Collapsible({defaultOpen:true,disabled:true,children:[Collapsible.Trigger({id:'t2',children:'t2'}),Collapsible.Content({keepMounted:true,children:'kept'})]}),
  Separator({id:'h'}),Separator({id:'v',orientation:'vertical'}),Separator({id:'deco',decorative:true,orientation:'vertical'})]);
 const trigger=t.find('view',{id:'t'});
 assert.deepEqual(attrs(trigger,'aria-expanded','aria-controls','data-state'),['false',undefined,'closed']);
 assert.equal(t.findAll(View,{id:'body'}).length,0);assert.equal(attrs(t.find(View,{id:'c'}),'data-state')[0],'closed');
 trigger.click();assert.deepEqual(attrs(trigger,'aria-expanded','aria-controls','data-state'),['true','body','open']);
 assert.equal(attrs(t.find(View,{id:'body'}),'data-state')[0],'open');
 trigger.key('Enter');assert.deepEqual(log,[true,false]);
 trigger.click();assert.deepEqual(log,[true,false,true]);
 const t2=t.find('view',{id:'t2'});
 assert.deepEqual(attrs(t2,'aria-expanded','data-disabled'),['true','']);t2.click();assert.equal(attrs(t2,'aria-expanded')[0],'true');
 assert.deepEqual(attrs(t.find(View,{id:'h'}),'role','aria-orientation','data-orientation'),['separator',undefined,'horizontal']);
 assert.deepEqual(attrs(t.find(View,{id:'v'}),'role','aria-orientation'),['separator','vertical']);
 assert.deepEqual(attrs(t.find(View,{id:'deco'}),'role','aria-orientation','data-orientation'),['none',undefined,'vertical']);
 t.dispose();
 const open=signal(false);
 const k=renderTest(()=>Collapsible({get open(){return open.value;},children:[Collapsible.Trigger({id:'t',children:'t'}),Collapsible.Content({id:'body',keepMounted:true,children:'body'})]}));
 assert.ok(k.find(View,{id:'body'}).element.attributes.has('hidden'));
 k.find('view',{id:'t'}).click();assert.ok(k.find(View,{id:'body'}).element.attributes.has('hidden'));
 open.value=true;assert.equal(k.find(View,{id:'body'}).element.attributes.has('hidden'),false);
 assert.throws(()=>renderTest(()=>Collapsible.Content({})),/Collapsible\.Content must be inside <Collapsible>/);
 k.dispose();
});
