// @lith-internals
// a11y(): same attributes and tree as the props, getter-only reactivity, layers.
import test from 'node:test';
import assert from 'node:assert/strict';
import { View, a11y, attachments } from '../../dist/index.js';
import { Button } from '../../../lapis-primitives/dist/components/button.js';
import {A11Y_KEYS} from '../../dist/dom/command-ids.js';
import {ARIA_ATTRIBUTES} from '../../dist/a11y/aria.js';
import {renderTest} from '../../dist/testing.js';
import {signal} from '../../dist/signals/index.js';
const attrs=n=>Object.fromEntries([...n.element.attributes]);
test('A11Y_KEYS covers every aria attribute except aria-disabled, plus role and tabIndex',()=>{
 const names=Object.values(A11Y_KEYS).filter(n=>n.startsWith('aria-')).sort();
 assert.deepEqual(names,ARIA_ATTRIBUTES.filter(n=>n!=='aria-disabled').slice().sort());
 assert.equal(A11Y_KEYS.role,'role');assert.equal(A11Y_KEYS.tabIndex,'tabIndex');assert.equal(Object.keys(A11Y_KEYS).length,54);
});
test('a11y() writes the attribute names and texts the semantics core reads (the old props\' attributes)',()=>{
 const t=renderTest(()=>View({use:[a11y({role:'switch',checked:true,label:'Wifi',tabIndex:0,describedBy:'d',hidden:false})]}),{accessibility:true});
 assert.deepEqual(attrs(t.find('view')),{role:'switch','aria-checked':'true','aria-label':'Wifi',tabIndex:'0','aria-describedby':'d','aria-hidden':'false'});
 assert.equal(t.accessibilityTree(),'- window\n  - switch "Wifi" [checked]');
 t.dispose();
});
test('a getter is reactive per key; a plain value is written once',()=>{
 const on=signal(false);
 const t=renderTest(()=>View({use:[a11y({role:'switch',get checked(){return on.value;}})]}));
 const n=t.find('view');assert.equal(attrs(n)['aria-checked'],'false');
 const before=t.log().length;on.value=true;
 assert.equal(attrs(n)['aria-checked'],'true');
 assert.deepEqual(t.log().slice(before).filter(l=>l.startsWith('setAttribute')),[`setAttribute ${n.element.id} aria-checked "true"`]);
 t.dispose();
});
test('disabled: true is the disabled attribute, "focusable" only aria-disabled; tabIndex and autofocus',()=>{
 const mode=signal(true);
 const t=renderTest(()=>[View({id:'a',use:[a11y({role:'button',get disabled(){return mode.value;}})]}),View({id:'b',use:[a11y({tabIndex:0,autofocus:true})]})]);
 const a=t.find('view',{id:'a'});assert.equal(attrs(a).disabled,'');assert.equal(attrs(a)['aria-disabled'],undefined);
 mode.value='focusable';assert.equal(attrs(a).disabled,undefined);assert.equal(attrs(a)['aria-disabled'],'true');
 mode.value=undefined;assert.equal(attrs(a).disabled,undefined);assert.equal(attrs(a)['aria-disabled'],undefined);
 const b=t.find('view',{id:'b'});assert.equal(attrs(b).tabIndex,'0');assert.equal(b.element.host.active,b.element.id);
 t.dispose();
});
test('layers: the last layer with a value wins; dropping a layer restores the one below',()=>{
 const user=signal([a11y({role:'radio',label:'user'})]);
 const t=renderTest(()=>View({get use(){return attachments([a11y({role:'checkbox',label:'default'})],user.value,[a11y({get checked(){return true;},label:undefined})]);}}));
 const n=t.find('view');assert.equal(attrs(n).role,'radio');assert.equal(attrs(n)['aria-label'],'user');assert.equal(attrs(n)['aria-checked'],'true');
 user.value=[];assert.equal(attrs(n).role,'checkbox');assert.equal(attrs(n)['aria-label'],'default');
 user.value=undefined;assert.equal(attrs(n).role,'checkbox');
 t.dispose();
});
test('unmounting an element does not write its a11y attributes back',()=>{
 const show=signal(true);
 const t=renderTest(()=>show.value?View({use:[a11y({role:'switch'})]}):null);
 const before=t.log().length;show.value=false;
 assert.deepEqual(t.log().slice(before).filter(l=>l.startsWith('setAttribute')),[]);t.dispose();
});
test('Button keeps its disabled semantics when written through a11y()',()=>{
 const props=renderTest(()=>Button({disabled:true,children:'x'}),{accessibility:true});
 const attached=renderTest(()=>Button({use:[a11y({disabled:true})],children:'x'}),{accessibility:true});
 assert.equal(attached.accessibilityTree(),props.accessibilityTree());props.dispose();attached.dispose();
});
test('the name is one thing: a later label replaces an earlier labelledBy and the reverse',()=>{
 const t=renderTest(()=>[View({id:'a',use:[a11y({labelledBy:'t'}),a11y({label:'user'})]}),View({id:'b',use:[a11y({label:'x'}),a11y({labelledBy:'t'})]}),View({id:'c',use:[a11y({labelledBy:'t'}),a11y({label:undefined})]})]);
 const a=attrs(t.find('view',{id:'a'})),b=attrs(t.find('view',{id:'b'})),c=attrs(t.find('view',{id:'c'}));
 assert.equal(a['aria-label'],'user');assert.equal(a['aria-labelledby'],undefined);
 assert.equal(b['aria-label'],undefined);assert.equal(b['aria-labelledby'],'t');
 assert.equal(c['aria-labelledby'],'t');t.dispose();
});
test('Layer-0 BaseProps (role, tabIndex, aria-label, aria-hidden) compose with a11y() layers and restore on layer drop',()=>{
 const override=signal(true);
 const t=renderTest(()=>View({
  role:'region',
  tabIndex:0,
  'aria-label':'Base Toolbar',
  'aria-hidden':false,
  get use(){return override.value?[a11y({role:'toolbar',labelledBy:'hdr',hidden:true})]:[];},
 }));
 const n=t.find('view');
 assert.equal(attrs(n).role,'toolbar');
 assert.equal(attrs(n).tabIndex,'0');
 assert.equal(attrs(n)['aria-label'],undefined,'labelledBy in Layer 1 supersedes Layer 0 aria-label');
 assert.equal(attrs(n)['aria-labelledby'],'hdr');
 assert.equal(attrs(n)['aria-hidden'],'true');
 override.value=false;
 assert.equal(attrs(n).role,'region');
 assert.equal(attrs(n).tabIndex,'0');
 assert.equal(attrs(n)['aria-label'],'Base Toolbar');
 assert.equal(attrs(n)['aria-labelledby'],undefined);
 assert.equal(attrs(n)['aria-hidden'],'false');
 t.dispose();
});
test('the order of `use` decides, not when each was attached; what stays is not attached again',()=>{
 let attached=0;const a=a11y({label:'a',role:'button',tabIndex:1}),b=a11y({label:'b',description:'of b'}),c=el=>{attached++;a11y({label:'c'})(el);};
 const list=signal([a,b]);
 const t=renderTest(()=>View({'aria-label':'own',get use(){return list.value;}})),n=t.find('view'),name=()=>attrs(n)['aria-label'];
 assert.equal(name(),'b');
 for(const [next,label] of [[[b,a],'a'],[[b],'b'],[[a,b],'b'],[[c,a,b],'b'],[[b,a,c],'c'],[[c,b,a],'a'],[[],'own'],[[b],'b']]){list.value=next;assert.equal(name(),label);}
 assert.equal(attached,1);assert.deepEqual([attrs(n).role,attrs(n)['aria-description']],[undefined,'of b']);
 t.dispose();
});
