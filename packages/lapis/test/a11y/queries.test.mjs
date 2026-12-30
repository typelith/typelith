// @lith-internals
// Accessibility A0: the query API of @lapisui/core/testing, the action router,
// activation, incremental batches and VirtualList positions.
import test from 'node:test';import assert from 'node:assert/strict';
import { View, Text, Input, Scroll, Show, For, VirtualList, a11y, contextMenu } from '../../dist/index.js';
import { Button } from '../../../lapis-primitives/dist/components/index.js';
import {renderTest,within} from '../../dist/testing.js';
import {expression} from '../../dist/runtime/runtime.js';
import {signal} from '../../dist/signals/index.js';
import {Checkbox} from '../../../lapis-primitives/dist/components/index.js';

test('getByRole family: name (string / RegExp), states, hidden; errors list the tree; query* / getAll* / find*',async()=>{
 const later=signal(false);
 const t=renderTest(()=>[
  Button({children:'保存'}),Button({children:'Save as…'}),Checkbox({children:'自动保存'}),
  View({use:[a11y({role:'heading',level:1})],children:'Top'}),View({use:[a11y({role:'heading'})],children:'Sub'}),
  View({use:[a11y({role:'slider',label:'Zoom',valueNow:3,valueMin:1,valueMax:5,valueText:'3x'})]}),
  View({use:[a11y({role:'link',current:'page'})],children:'Here'}),View({use:[a11y({role:'link'})],children:'There'}),
  View({use:[a11y({hidden:true})],children:Button({children:'Ghost'})}),
  Show({get when(){return later.value;},children:()=>View({use:[a11y({role:'dialog',label:'Later'})],children:'x'})}),
 ]);
 assert.equal(t.getByRole('button',{name:'保存'}).a11y.name,'保存');
 assert.equal(t.getByRole('button',{name:/^Save/}).a11y.name,'Save as…');
 assert.equal(t.getAllByRole('button').length,2);
 assert.equal(t.getByRole('checkbox',{name:'自动保存',checked:false}).a11y.role,'checkbox');
 assert.equal(t.queryByRole('checkbox',{checked:true}),null);
 assert.equal(t.getByRole('heading',{level:1}).a11y.name,'Top');
 assert.equal(t.getByRole('slider',{value:{now:3,min:1,max:5,text:'3x'}}).a11y.name,'Zoom');
 assert.equal(t.queryByRole('slider',{value:{now:4}}),null);
 assert.equal(t.getByRole('link',{current:true}).a11y.name,'Here');assert.equal(t.getByRole('link',{current:false}).a11y.name,'There');
 assert.equal(t.getByRole('link',{current:'page'}).a11y.name,'Here');
 assert.equal(t.queryByRole('button',{name:'Ghost'}),null);assert.equal(t.getByRole('button',{name:'Ghost',hidden:true}).a11y.hidden,true);
 assert.throws(()=>t.getByRole('button',{name:'Missing'}),e=>{assert.match(e.message,/Unable to find a node with role "button" and name "Missing"/);assert.match(e.message,/Accessibility tree:\n- window\n  - button "保存"/);return true;});
 assert.throws(()=>t.getByRole('button'),/Found 2 nodes with role "button"/);
 assert.throws(()=>t.queryByRole('button'),/Found 2 nodes/);
 assert.throws(()=>t.getAllByRole('dialog'),/Unable to find/);
 assert.deepEqual(t.queryAllByRole('dialog'),[]);
 const pending=t.findByRole('dialog',{name:'Later'});later.value=true;
 assert.equal((await pending).a11y.name,'Later');
 assert.equal((await t.findAllByRole('heading')).length,2);
 await assert.rejects(t.findByRole('alert'),/Unable to find a node with role "alert"/);
 t.dispose();
});

test('getByLabelText / getByText and their families; within() scopes every query',async()=>{
 const t=renderTest(()=>[
  Text({id:'user-label',children:'用户名'}),Input({use:[a11y({labelledBy:'user-label'})]}),Input({placeholder:'Search'}),
  View({use:[a11y({role:'group',label:'Left'})],children:[Button({children:'OK'}),Text({children:'Left text'})]}),
  View({use:[a11y({role:'group',label:'Right'})],children:[Button({children:'OK'}),Text({children:'Right text'})]}),
 ]);
 const user=t.getByLabelText('用户名');user.type('abc');
 assert.equal(user.a11y.value,'abc');assert.equal(t.getByRole('textbox',{name:'用户名'}).a11y.value,'abc');
 assert.equal(t.getByLabelText('Search').a11y.states.placeholder,'Search');
 assert.equal(t.queryByLabelText('Nope'),null);assert.equal(t.getAllByLabelText(/Left|Right/).length,2);
 assert.equal((await t.findByLabelText('Left')).a11y.role,'group');assert.equal((await t.findAllByLabelText(/e/)).length,2);
 assert.throws(()=>t.getByText('OK'),/Found 2 nodes with text "OK"/);
 const left=t.getByRole('group',{name:'Left'});
 const scoped=within(left);
 assert.equal(scoped.getByText('OK').a11y.role,'button','a button\'s text finds the button');
 assert.equal(scoped.getByText('Left text').a11y.role,'text');
 assert.equal(scoped.queryByText('Right text'),null);
 assert.equal(scoped.getAllByText(/text/).length,1);assert.equal(t.queryAllByText(/text/).length,2);
 assert.equal((await scoped.findByText('OK')).a11y.name,'OK');assert.equal((await scoped.findAllByText(/./)).length,2);
 assert.equal(scoped.getByRole('button',{name:'OK'}).a11y.name,'OK');
 assert.equal(scoped.accessibilityTree(),'- group "Left"\n  - button "OK"\n  - text "Left text"');
 assert.throws(()=>within({}),/within\(\) takes a node/);
 t.dispose();
});

test('action router: click / focus / blur / expand / increment / setValue / scroll / context menu; dropped on disabled, hidden, blocked',()=>{
 const log=[];
 const value=signal(5);
 const t=renderTest(()=>[
  Button({onClick:e=>log.push('click '+e.detail),onFocus:()=>log.push('focus'),onBlur:()=>log.push('blur'),use:[contextMenu({onOpen:()=>log.push('menu')})],children:'Go'}),
  Button({disabled:true,onClick:()=>log.push('never'),children:'Off'}),
  Button({use:[a11y({disabled:'focusable'})],onClick:()=>log.push('never'),children:'Soft off'}),
  View({use:[a11y({role:'slider',tabIndex:0,label:'Level',get valueNow(){return value.value;}})],onKeyDown:e=>{if(e.key==='ArrowUp')value.value++;if(e.key==='ArrowDown')value.value--;if(e.key==='ArrowRight')log.push('right');}}),
  View({use:[a11y({role:'slider',tabIndex:0,label:'Pan',orientation:'horizontal'})],onKeyDown:e=>log.push('pan '+e.key)}),
  Input({use:[a11y({label:'Name'})],onInput:e=>log.push('input '+e.data),onChange:()=>log.push('change'),onClick:()=>log.push('input clicked')}),
  Input({use:[a11y({label:'Fixed'})],readOnly:true}),
  Scroll({use:[a11y({label:'List'})],children:[View({style:{height:1000},children:Button({children:'Deep'})})]}),
 ],{sizes:{scroll:{width:100,height:200}}});
 const go=t.getByRole('button',{name:'Go'});
 assert.equal(go.perform('click'),true);assert.deepEqual(log,['click 0'],'Click does not move focus and has no pointer events');
 assert.equal(go.perform('focus'),true);assert.equal(go.a11y.states.focused,true);
 assert.equal(go.perform('blur'),true);assert.equal(go.a11y.states.focused,false);
 assert.equal(go.perform('showContextMenu'),true);
 assert.equal(go.perform('expand'),false,'no aria-expanded');
 assert.equal(t.getByRole('button',{name:'Off'}).perform('click'),false);
 assert.equal(t.getByRole('button',{name:'Off'}).perform('focus'),false);
 assert.equal(t.getByRole('button',{name:'Soft off'}).perform('click'),false,'aria-disabled drops actions too');
 const level=t.getByRole('slider',{name:'Level'});
 assert.equal(level.perform('increment'),true);assert.equal(level.perform('increment'),true);assert.equal(level.a11y.value,'7');
 assert.equal(level.perform('decrement'),true);assert.equal(level.a11y.states.valueNow,6);assert.equal(level.a11y.states.focused,true,'increment focuses first');
 t.getByRole('slider',{name:'Pan'}).perform('increment');t.getByRole('slider',{name:'Pan'}).perform('decrement');
 const name=t.getByRole('textbox',{name:'Name'});
 assert.equal(name.perform('click'),true);assert.equal(name.a11y.states.focused,true);
 assert.equal(name.perform('setValue',{value:'Ada'}),true);assert.equal(name.a11y.value,'Ada');assert.equal(name.element.value,'Ada');
 assert.equal(t.getByRole('textbox',{name:'Fixed'}).perform('setValue',{value:'x'}),false);
 assert.equal(go.perform('setValue',{value:'x'}),false);
 assert.deepEqual(log.filter(x=>x.startsWith('pan')||x.startsWith('input')||x==='change'),['pan ArrowRight','pan ArrowLeft','input Ada','change']);
 assert.equal(log.includes('input clicked'),false,'Click on a text entry focuses it instead');
 const list=t.getByRole('scrollview',{name:'List'}),element=list.element;
 assert.equal(list.perform('scrollDown'),true);assert.equal(element.scrollTop,160);
 assert.equal(list.perform('scrollUp'),true);assert.equal(element.scrollTop,0);
 assert.equal(list.perform('scrollRight'),true);assert.equal(element.scrollLeft,80);assert.equal(list.perform('scrollLeft'),true);assert.equal(element.scrollLeft,0);
 assert.equal(list.perform('setScrollOffset',{x:0,y:300}),true);assert.equal(element.scrollTop,300);
 assert.equal(go.perform('scrollDown'),false);
 const deep=t.getByRole('button',{name:'Deep'});assert.ok(deep.a11y.actions.includes('scrollIntoView'));
 assert.equal(deep.perform('scrollIntoView'),true);assert.ok(t.log().includes('scrollIntoView '+deep.element.id));
 t.dispose();
});

test('semantics stay off until a query (no hooks run); announcements only cover changes after activation',()=>{
 const text=signal('a');
 const t=renderTest(()=>View({use:[a11y({role:'status'})],children:expression(()=>text.value)}));
 const host=t.window.root.host;
 assert.equal(host.semantics,undefined);text.value='b';assert.equal(host.semantics,undefined);
 assert.deepEqual(t.announcements(),[]);assert.ok(host.semantics);
 text.value='c';t.advance(120);
 assert.deepEqual(t.announcements(),[{text:'c',politeness:'polite'}]);
 t.dispose();assert.equal(host.semantics,undefined);
});

test('incremental batches: one per flush, only changed records; text inside a button re-sends the button; removal; focus; verify()',()=>{
 const label=signal('One'),shown=signal(true),items=signal(['a','b']);
 const t=renderTest(()=>[
  Button({id:'b',children:[Text({children:expression(()=>label.value)})]}),
  Text({id:'ref',children:expression(()=>label.value)}),View({use:[a11y({role:'region',labelledBy:'ref'})],children:'r'}),
  Show({get when(){return shown.value;},children:()=>View({use:[a11y({role:'note'})],children:'shown'})}),
  For({get each(){return items.value;},children:item=>Button({children:item})}),
 ],{accessibility:true});
 const host=t.window.root.host,semantics=host.semantics,batches=[];
 semantics.listen(batch=>batches.push(batch));
 assert.equal(semantics.flush(),null,'nothing changed since activation (the activation batch was taken)');
 label.value='Two';
 const batch=semantics.flush();assert.deepEqual(batches,[batch]);
 assert.equal(batch.full,false);
 const changed=batch.changed.map(r=>r.role+':'+r.name).sort();
 assert.ok(changed.includes('button:Two'),changed);assert.ok(changed.includes('region:Two'),'referrers re-sent: '+changed);
 assert.ok(changed.length<=5,changed);
 assert.equal(semantics.flush(),null);
 shown.value=false;
 const removed=semantics.flush();assert.equal(removed.removed.length>=1,true);assert.ok(removed.changed.some(r=>r.role==='window'),'the parent with the changed child list');
 items.value=['b','c','a'];assert.deepEqual(t.getAllByRole('button').map(b=>b.a11y.name),['Two','b','c','a']);
 assert.deepEqual(semantics.verify(),[]);
 const c=t.getByRole('button',{name:'c'});batches.length=0;c.focus();
 assert.equal(batches.length,1,'the focus event ends a frame');
 const focus=batches[0];assert.equal(focus.changed.length,0);assert.equal(focus.focus,t.getByRole('button',{name:'c'}).element.id);
 t.dispose();
});

test('incremental soak: random edits keep the kept records equal to a fresh build',()=>{
 const rows=signal([]),flags=signal({hidden:false,role:'list',label:'L'});
 let seed=7;const random=n=>{seed=(seed*1103515245+12345)%2147483648;return seed%n;};
 const t=renderTest(()=>View({use:[a11y({get role(){return flags.value.role;},get label(){return flags.value.label;},get hidden(){return flags.value.hidden;}})],
  children:For({get each(){return rows.value;},children:r=>View({use:[a11y({role:'listitem',labelledBy:'row'+((r.id+1)%5)})],id:'row'+r.id,children:[Text({children:'Row '+r.id}),Button({children:['x',String(r.id)]}),' tail']})})}),{accessibility:true});
 const semantics=t.window.root.host.semantics;
 for(let step=0;step<200;step++){
  const kind=random(4);
  if(kind===0)rows.value=[...rows.value,{id:random(8)}];
  else if(kind===1)rows.value=rows.value.filter((_,i)=>i!==random(rows.value.length+1));
  else if(kind===2)rows.value=[...rows.value].reverse();
  else flags.value={hidden:random(3)===0,role:['list','group','none'][random(3)],label:'L'+random(3)};
  if(step%7===0)assert.deepEqual(semantics.verify(),[],'step '+step);
 }
 assert.deepEqual(semantics.verify(),[]);
 t.dispose();
});

test('VirtualList: rows with a list item role get aria-posinset / aria-setsize of the data, not of the window; no DOM attributes',()=>{
 const data=signal(Array.from({length:100},(_,i)=>'Item '+i));
 const t=renderTest(()=>View({use:[a11y({role:'list',label:'Items'})],children:VirtualList({get each(){return data.value;},size:20,children:item=>View({use:[a11y({role:'listitem'})],children:item})})}),{sizes:{scroll:{width:100,height:60}}});
 const rows=t.getAllByRole('listitem');
 assert.ok(rows.length<20,'only the window is mounted');
 assert.deepEqual(rows.slice(0,3).map(r=>[r.text,r.a11y.states.posinset,r.a11y.states.setsize]),[['Item 0',1,100],['Item 1',2,100],['Item 2',3,100]]);
 assert.equal(rows[0].element.attributes.has('aria-posinset'),false);
 data.value=['First',...data.value];
 for(const row of t.getAllByRole('listitem'))assert.deepEqual([row.text,row.a11y.states.setsize],[data.value[row.a11y.states.posinset-1],101]);
 t.getByRole('scrollview').perform('setScrollOffset',{x:0,y:1000});
 const after=t.getAllByRole('listitem');
 assert.equal(after.some(r=>r.a11y.states.posinset>=50),true,after.map(r=>r.a11y.states.posinset).join());
 for(const row of after)assert.equal(row.text,row.a11y.states.posinset===1?'First':'Item '+(row.a11y.states.posinset-2));
 t.dispose();
});
