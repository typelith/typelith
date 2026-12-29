// @lith-internals
// Accessibility A0: the semantics of the built-in elements on the testing host.
import test from 'node:test';import assert from 'node:assert/strict';
import { View, Text, Image, Icon, Input, TextArea, Scroll, a11y } from '../../dist/index.js';
import { Button } from '../../../lapis-primitives/dist/components/index.js';
import {renderTest} from '../../dist/testing.js';
import {expression} from '../../dist/runtime/runtime.js';
import {signal} from '../../dist/signals/index.js';
import {collapse,idrefs} from '../../dist/a11y/name.js';
import {platformRole,knownRole} from '../../dist/a11y/roles.js';
import {ARIA_ROLES} from '../../dist/a11y/aria.js';

const html=(...pairs)=>pairs.map(([k,v])=>[k,()=>v]);
const tree=(fn,options)=>{const t=renderTest(fn,options);const out=t.accessibilityTree();t.dispose();return out;};

test('one row each: window, View, Text, Button, Image, Icon, Input types, TextArea, Scroll',()=>{
 const t=renderTest(()=>[
  View({id:'plain',children:Text({children:'inside a plain view'})}),
  Button({id:'b',children:'Save'}),
  Image({id:'img',src:'a.png',alt:'A cat'}),Image({id:'deco',src:'b.png',alt:''}),Image({id:'unnamed',src:'c.png'}),
  Icon({id:'icon',name:'x'}),Icon({use:[a11y({label:'Close'})],id:'named',name:'x'}),
  Input({id:'text',placeholder:'Name'}),Input({id:'pw',type:'password',value:'añ😀'}),Input({use:[a11y({label:'Mail'})],id:'mail',type:'email'}),
  Input({use:[a11y({label:'Find'})],id:'search',type:'search'}),Input({use:[a11y({label:'Count'})],id:'num',type:'number'}),
  TextArea({use:[a11y({label:'Notes'})],id:'area',value:'two\nlines'}),
  Scroll({use:[a11y({label:'Feed'})],id:'scroll',children:Text({children:'row'})}),Scroll({id:'hscroll',horizontal:true}),
 ]);
 const info=id=>t.find(t.window.root.host.nodes.find(n=>n.attributes.get('id')===id).kind,{id}).a11y;
 assert.equal(t.getByRole('window').a11y.platformRole,'Window');
 assert.deepEqual([info('plain').role,info('plain').platformRole],['generic','GenericContainer']);
 assert.deepEqual([info('b').role,info('b').name,info('b').platformRole,info('b').actions],['button','Save','Button',['focus','click']]);
 assert.deepEqual([info('img').role,info('img').name,info('img').platformRole],['img','A cat','Image']);
 assert.equal(info('deco').hidden,true);assert.deepEqual([info('unnamed').name,info('unnamed').hidden],['',false]);
 assert.equal(info('icon').hidden,true);assert.deepEqual([info('named').role,info('named').name,info('named').hidden],['img','Close',false]);
 assert.deepEqual([info('text').role,info('text').name,info('text').platformRole,info('text').states.placeholder],['textbox','Name','TextInput','Name']);
 assert.deepEqual([info('pw').platformRole,info('pw').value],['PasswordInput','•••']);
 assert.deepEqual([info('mail').platformRole,info('search').role,info('search').platformRole,info('num').role,info('num').platformRole],['EmailInput','searchbox','SearchInput','spinbutton','NumberInput']);
 assert.deepEqual([info('area').role,info('area').platformRole,info('area').states.multiline,info('area').value],['textbox','MultilineTextInput',true,'two\nlines']);
 assert.deepEqual([info('scroll').role,info('scroll').name,info('scroll').platformRole,info('scroll').states.orientation,info('scroll').actions],['scrollview','Feed','ScrollView','vertical',['scrollUp','scrollDown','setScrollOffset']]);
 assert.deepEqual(info('hscroll').actions,['scrollLeft','scrollRight','setScrollOffset']);
 assert.deepEqual(info('text').actions,['focus','click','setValue']);
 assert.equal(t.accessibilityTree(),`- window
  - text "inside a plain view"
  - button "Save"
  - img "A cat"
  - img
  - img "Close"
  - textbox "Name"
  - textbox: •••
  - textbox "Mail"
  - searchbox "Find"
  - spinbutton "Count"
  - textbox "Notes": two
lines
  - scrollview "Feed"
    - text "row"
  - scrollview`);
 t.dispose();
});

test('text: adjacent text nodes merge into one run, elements split runs, a Text of only text is itself the static text',()=>{
 const n=signal(1);
 const t=renderTest(()=>[
  View({id:'v',children:['Saved ',expression(()=>n.value),' times',Text({children:'!'}),'  after  ']}),
  Text({id:'mixed',children:['a ',Button({children:'b'}),' c']}),
  Text({id:'empty',children:'   '}),
 ]);
 // A Text with an inline component is a paragraph; the component splits its text into two runs
 assert.equal(t.accessibilityTree(),'- window\n  - text "Saved 1 times"\n  - text "!"\n  - text "after"\n  - paragraph\n    - text "a"\n    - button "b"\n    - text "c"');
 const run=t.getByText('Saved 1 times');
 assert.deepEqual([run.a11y.role,run.a11y.platformRole,run.a11y.value],['text','Label','Saved 1 times']);
 n.value=22;assert.equal(t.getByText(/^Saved/).a11y.name,'Saved 22 times');
 assert.equal(t.getByText(/^Saved/).element,run.element,'the run keeps the id of its first text node');
 t.dispose();
});

test('presentational children: a button\'s subtree is in its name, not in the tree; hidden subtrees are left out',()=>{
 const shown=signal(true);
 const t=renderTest(()=>[
  Button({id:'b',children:[Icon({use:[a11y({label:'Trash'})],name:'x'}),Text({children:'Delete'}),View({use:[a11y({hidden:true})],children:'secret'}),Image({src:'i',alt:'img'})]}),
  View({use:[a11y({hidden:'true'})],children:Button({children:'Hidden button'})}),
  View({get style(){return shown.value?undefined:{display:'none'};},children:Button({children:'Toggled'})}),
  View({use:[a11y({role:'heading',level:3})],children:'Title'}),
 ]);
 assert.equal(t.getByRole('button',{name:'Trash Delete img'}).a11y.name,'Trash Delete img');
 assert.equal(t.queryByRole('button',{name:'Hidden button'}),null);
 assert.equal(t.getByRole('button',{name:'Hidden button',hidden:true}).a11y.hidden,true);
 assert.equal(t.accessibilityTree(),'- window\n  - button "Trash Delete img"\n  - button "Toggled"\n  - heading "Title" [level=3]');
 assert.throws(()=>t.find('text',{text:'Delete'}).a11y,/not in the accessibility tree/);
 shown.value=false;
 assert.equal(t.queryByRole('button',{name:'Toggled'}),null);
 assert.match(t.accessibilityTree({hidden:true}),/- button "Toggled" \[hidden\]/);
 t.dispose();
});

test('names: aria-labelledby (hidden targets too, ids in order) over aria-label over alt / content / placeholder; descriptions',()=>{
 const t=renderTest(()=>[
  Text({id:'l1',children:'First'}),View({id:'l2',style:{display:'none'},children:'Second'}),View({use:[a11y({label:'Third'})],id:'l3',children:'ignored'}),
  Button({use:[a11y({labelledBy:'l1 missing l2 l3',label:'not used'})],children:'content'}),
  Button({use:[a11y({label:'  Labelled  '})],children:'content'}),
  Input({use:[a11y({label:'Over placeholder'})],placeholder:'p'}),
  View({use:[a11y({role:'checkbox'})],children:['Accept ',Input({value:'terms'})]}),
  Button({use:[a11y({describedBy:'l1 l3',description:'unused'})],children:'d1'}),Button({use:[a11y({description:'Plain'})],children:'d2'}),
  View({use:[a11y({role:'group'})],children:'groups are not named by content'}),
  Input({use:[a11y({role:'none',label:'focusable none keeps its role'})]}),View({use:[a11y({role:'none'})],children:'none is generic'}),Image({use:[a11y({role:'presentation',label:'Named'})],src:'x'}),View({use:[a11y({role:'nonsense'})],children:'unknown roles fall back'}),
 ]);
 assert.equal(t.getByRole('button',{name:'First Second Third'}).a11y.states.focusable,true);
 assert.equal(t.getByLabelText('First Second Third').a11y.role,'button');
 t.getByRole('button',{name:'Labelled'});t.getByLabelText('Over placeholder');
 assert.equal(t.getByRole('checkbox').a11y.name,'Accept terms');
 assert.equal(t.getByRole('button',{name:'d1'}).a11y.description,'First Third');
 assert.equal(t.getByRole('button',{name:'d2'}).a11y.description,'Plain');
 assert.equal(t.getByRole('group').a11y.name,'');
 assert.equal(t.queryAllByLabelText(/content/).length,0,'content names are not labels');
 assert.equal(t.accessibilityTree(),`- window
  - text "First"
  - text "ignored"
  - button "First Second Third"
  - button "Labelled"
  - textbox "Over placeholder"
  - checkbox "Accept terms" [unchecked]
  - button "d1"
  - button "d2"
  - group
    - text "groups are not named by content"
  - textbox "focusable none keeps its role"
  - text "none is generic"
  - img "Named"
  - text "unknown roles fall back"`);
 t.dispose();
});

test('states: aria-* map to the record; checkable roles default to unchecked; heading level 2; disabled forms',()=>{
 const t=renderTest(()=>[
  Button({use:[a11y({pressed:true})],id:'toggle',children:'Bold'}),Button({use:[a11y({pressed:'mixed'})],children:'Mixed'}),Button({disabled:true,children:'Off'}),
  View({use:[a11y({role:'switch',tabIndex:0,checked:'mixed',required:true,invalid:'spelling',readOnly:true,busy:true})],children:'S'}),
  View({use:[a11y({role:'radio'})],children:'R'}),
  View({use:[a11y({role:'heading'})],children:'H'}),View({use:[a11y({role:'link',current:'page'})],children:'Home'}),
  View({use:[a11y({role:'slider',valueNow:5,valueMin:0,valueMax:10,valueText:'five',orientation:'horizontal',label:'Volume'})]}),
  View({use:[a11y({role:'progressbar',valueNow:30,label:'Load'})]}),
  View({use:[a11y({role:'tab',selected:true,controls:'p1 nowhere'})],children:'T'}),View({use:[a11y({role:'tabpanel',modal:true,multiSelectable:true,keyShortcuts:'Alt+P',roleDescription:'pane'})],id:'p1',children:'P'}),
  Button({use:[a11y({expanded:false,hasPopup:true,disabled:'focusable'})],children:'Menu'}),
  View({use:[a11y({role:'listbox'})],children:View({use:[a11y({role:'option',posInSet:2,setSize:9})],children:'O'})}),
 ]);
 const s=(role,name)=>t.getByRole(role,name===undefined?{}:{name}).a11y;
 assert.deepEqual([s('button','Bold').states.pressed,s('button','Mixed').states.pressed,s('button','Off').states.disabled,s('button','Off').actions],[true,'mixed',true,[]]);
 const sw=s('switch');assert.deepEqual([sw.states.checked,sw.states.required,sw.states.invalid,sw.states.readonly,sw.states.busy],['mixed',true,true,true,true]);
 assert.equal(s('radio').states.checked,false);
 assert.equal(s('heading').states.level,2);assert.equal(s('link').states.current,'page');
 const slider=s('slider');assert.deepEqual([slider.value,slider.states.valueNow,slider.states.valueMin,slider.states.valueMax,slider.states.orientation,slider.actions],['five',5,0,10,'horizontal',['click'].filter(()=>false).concat(['increment','decrement'])]);
 assert.equal(s('progressbar').value,'30');
 const tab=s('tab'),panel=s('tabpanel');
 assert.deepEqual([tab.states.selected,panel.states.modal,panel.states.multiselectable],[true,true,true]);
 const record=t.window.root.host.semantics.records();
 const tabRecord=[...record.values()].find(r=>r.role==='tab'),panelRecord=[...record.values()].find(r=>r.role==='tabpanel');
 assert.deepEqual(tabRecord.controls,[panelRecord.id],'unknown ids are dropped');
 assert.deepEqual([panelRecord.keyShortcuts,panelRecord.roleDescription,panelRecord.authorId],['Alt+P','pane','p1']);
 const menu=s('button','Menu');assert.deepEqual([menu.states.expanded,menu.states.hasPopup,menu.states.disabled,menu.states.focusable,menu.actions],[false,'menu',true,true,[]]);
 assert.deepEqual([s('option').states.posinset,s('option').states.setsize,s('option').states.selected],[2,9,false]);
 assert.equal(t.accessibilityTree(),`- window
  - button "Bold" [pressed]
  - button "Mixed" [pressed=mixed]
  - button "Off" [disabled]
  - switch "S" [mixed] [required] [invalid] [readonly] [busy]
  - radio "R" [unchecked]
  - heading "H" [level=2]
  - link "Home" [current=page]
  - slider "Volume": five
  - progressbar "Load": 30
  - tab "T" [selected]
  - tabpanel [modal]
    - text "P"
  - button "Menu" [collapsed] [disabled]
  - listbox
    - option "O"`);
 t.dispose();
});

test('every ARIA role resolves to itself and has an AccessKit role; helpers collapse and split like the browser',()=>{
 for(const role of ARIA_ROLES){
  assert.ok(knownRole(role),role);
  const expected=role==='none'||role==='presentation'?'generic':role==='image'?'img':role;
  const t=renderTest(()=>View({use:[a11y({role})],children:'x'}));
  const records=[...t.window.root.host.semantics?.records()?.values()??[]];void records;
  assert.equal(t.queryAllByRole(role==='image'?'img':role,{hidden:true}).length+(expected==='generic'?1:0)>=1,true,role);
  if(expected!=='generic')assert.notEqual(t.getByRole(expected).a11y.platformRole,'GenericContainer',role);
  t.dispose();
 }
 assert.deepEqual([platformRole('separator',null,false),platformRole('deletion',null,false),platformRole('option',null,false),platformRole('textbox','password',false),platformRole('textbox',null,true)],['Splitter','ContentDeletion','ListBoxOption','PasswordInput','MultilineTextInput']);
 assert.equal(collapse('  a \n\t b  '),'a b');assert.deepEqual(idrefs(' a  b\nc '),['a','b','c']);
 assert.equal(tree(()=>View({use:[a11y({role:'buton'})],children:'typo'})),'- window\n  - text "typo"');
});

test('a password never reaches a name or an announcement', () => {
  const pw = id => Input({ id, type: 'password', value: 'secret' });
  const t = renderTest(() => [
    pw('pw'), Button({ use: [a11y({ labelledBy: 'pw' })], children: 'x' }), Button({ children: ['Show ', pw('in')] }),
  ]);
  assert.equal(t.accessibilityTree().includes('secret'), false, t.accessibilityTree());
  t.dispose();
});
