// @lith-internals
// Accessibility A0: role, name and state of every @lapisui/primitives part,
// before and after interaction, by keys / pointer and by screen reader actions (perform), with snapshots of typical uses.
import test from 'node:test';import assert from 'node:assert/strict';
import { View, Text, NavigationStack, Sheet, a11y } from '../../dist/index.js';
import { Button } from '../../../lapis-primitives/dist/components/index.js';
import {renderTest,within} from '../../dist/testing.js';
import {expression} from '../../dist/runtime/runtime.js';
import {signal} from '../../dist/signals/index.js';
import {Checkbox,Switch,RadioGroup,Tabs,Collapsible,Separator,Dialog,Popover,Menu,Toaster,toasts,tooltip,confirm} from '../../../lapis-primitives/dist/components/index.js';

/** The kept (incremental) records equal a fresh build: the dirty marking missed nothing. */
const verified=t=>assert.deepEqual(t.window.root.host.semantics.verify(),[]);
const children=(get)=>({get children(){return get();}});

test('Dialog: trigger state, content named by Title and described by Description, modal hides the page, focus trapped and restored',async()=>{
 const t=renderTest(()=>[Button({children:'Outside'}),Dialog(children(()=>[
  Dialog.Trigger({children:'Delete…'}),
  Dialog.Portal({children:[Dialog.Popup({children:[Dialog.Title({children:'Confirm delete'}),Dialog.Description({children:'This cannot be undone.'}),Dialog.Close({children:'Cancel'}),Button({children:'Delete'})]})]}),
 ]))],{accessibility:true});
 const trigger=t.getByRole('button',{name:'Delete…'});
 assert.deepEqual([trigger.a11y.states.expanded,trigger.a11y.states.hasPopup,trigger.a11y.actions],[false,'dialog',['focus','click','expand']]);
 // A screen reader moves focus with Focus (not with Click), then expands.
 assert.equal(trigger.perform('focus'),true);assert.equal(trigger.perform('expand'),true);
 const dialog=await t.findByRole('dialog',{name:'Confirm delete'});
 assert.deepEqual([dialog.a11y.description,dialog.a11y.states.modal,t.getByRole('button',{name:'Delete…',hidden:true}).a11y.states.expanded],['This cannot be undone.',true,true]);
 assert.equal(t.queryByRole('button',{name:'Outside'}),null,'the page below a modal dialog is hidden');
 assert.equal(t.accessibilityTree(),`- window
  - dialog "Confirm delete" [modal]
    - text "Confirm delete"
    - text "This cannot be undone."
    - button "Cancel"
    - button "Delete"`);
 const host=t.window.root.host;
 assert.equal(host.active,t.getByRole('button',{name:'Cancel'}).element.id,'focus moves into the dialog');
 within(dialog).getByRole('button',{name:'Delete'}).key('Tab');assert.equal(host.active,t.getByRole('button',{name:'Cancel'}).element.id,'Tab loops inside');
 verified(t);
 t.getByRole('button',{name:'Cancel'}).perform('click');await t.settle();
 assert.equal(t.queryByRole('dialog'),null);
 assert.equal(host.active,t.getByRole('button',{name:'Delete…'}).element.id,'focus returns to the trigger');
 assert.equal(t.getByRole('button',{name:'Delete…'}).a11y.states.expanded,false);
 verified(t);t.dispose();
});

test('confirm(): alertdialog named by its title, described by the message; Escape cancels',async()=>{
 let answer;
 const t=renderTest(()=>Button({onClick:()=>{void confirm('Discard the draft?',{title:'Discard'}).then(v=>{answer=v;});},children:'Go'}));
 t.getByRole('button',{name:'Go'}).click();
 const dialog=t.getByRole('alertdialog',{name:'Discard'});
 assert.deepEqual([dialog.a11y.description,dialog.a11y.states.modal],['Discard the draft?',true]);
 assert.deepEqual(within(dialog).getAllByRole('button').map(b=>b.a11y.name),['Cancel','OK']);
 dialog.key('Escape');await t.settle();assert.equal(answer,false);assert.equal(t.queryByRole('alertdialog'),null);
 t.dispose();
});

test('Popover: non-modal dialog named by its trigger; an author name wins; the page stays visible',async()=>{
 const t=renderTest(()=>[
  Popover(children(()=>[Popover.Trigger({children:'Share'}),Popover.Content({children:[Text({children:'Link copied'}),Popover.Close({children:'Done'})]})])),
  Popover(children(()=>[Popover.Trigger({id:'own',children:'Filter'}),Popover.Content({use:[a11y({label:'Filters'})],children:'…'})])),
  Popover(children(()=>[Popover.Trigger({children:'Info'}),Popover.Content({use:[a11y({labelledBy:'heading'})],children:Text({id:'heading',children:'About'})})])),
 ]);
 t.getByRole('button',{name:'Share'}).click();
 const share=t.getByRole('dialog',{name:'Share'});
 assert.equal(share.a11y.states.modal,false);
 const trigger=t.getByRole('button',{name:'Share'});assert.match(trigger.element.attributes.get('id'),/^lapis-popover-trigger-/);
 assert.equal(trigger.a11y.states.expanded,true);
 t.getByRole('button',{name:'Done'}).perform('click');await t.settle();
 t.getByRole('button',{name:'Filter'}).perform('click');
 const filters=t.getByRole('dialog',{name:'Filters'});assert.equal(filters.element.attributes.has('aria-labelledby'),false);
 assert.equal(t.getByRole('button',{name:'Filter'}).element.attributes.get('id'),'own');
 filters.key('Escape');await t.settle();
 t.getByRole('button',{name:'Info'}).click();
 assert.equal(t.getByRole('dialog',{name:'About'}).element.attributes.get('aria-labelledby'),'heading','a user aria-labelledby prop reaches the part');
 verified(t);t.dispose();
});

test('Menu: menu named by its trigger, items with roles and states, sub menu named by its sub trigger, screen reader expand',async()=>{
 const checked=signal(true),radio=signal('a');
 const t=renderTest(()=>Menu(children(()=>[
  Menu.Trigger({children:'Edit'}),
  Menu.Content({children:[
   Menu.Label({children:'Clipboard'}),Menu.Item({children:'Copy'}),Menu.Item({disabled:true,children:'Paste'}),Menu.Separator({}),
   Menu.CheckboxItem({get checked(){return checked.value;},onCheckedChange:v=>{checked.value=v;},children:['Wrap',Menu.ItemIndicator({children:'✓'})]}),
   Menu.RadioGroup({use:[a11y({label:'Theme'})],get value(){return radio.value;},onValueChange:v=>{radio.value=v;},children:[Menu.RadioItem({value:'a',children:'Light'}),Menu.RadioItem({value:'b',children:'Dark'})]}),
   Menu.Sub(children(()=>[Menu.SubTrigger({children:'Share'}),Menu.SubContent({children:[Menu.Item({children:'Mail'})]})])),
  ]}),
 ])),{accessibility:true});
 const trigger=t.getByRole('button',{name:'Edit'});
 assert.deepEqual([trigger.a11y.states.hasPopup,trigger.a11y.states.expanded],['menu',false]);
 trigger.perform('expand');
 const menu=t.getByRole('menu',{name:'Edit'});assert.equal(menu.a11y.states.orientation,'vertical');
 assert.deepEqual([t.getByRole('menuitem',{name:'Paste'}).a11y.states.disabled,t.getByRole('menuitemcheckbox').a11y.states.checked,t.getByRole('menuitemradio',{name:'Light',checked:true}).a11y.name],[true,true,'Light']);
 assert.equal(t.getByRole('menuitem',{name:'Paste'}).perform('click'),false,'disabled items drop actions');
 assert.equal(t.accessibilityTree(),`- window
  - button "Edit" [expanded]
  - menu "Edit"
    - text "Clipboard"
    - menuitem "Copy"
    - menuitem "Paste" [disabled]
    - separator
    - menuitemcheckbox "Wrap ✓" [checked]
    - group "Theme"
      - menuitemradio "Light" [checked]
      - menuitemradio "Dark" [unchecked]
    - menuitem "Share" [collapsed]`);
 const share=t.getByRole('menuitem',{name:'Share'});
 assert.deepEqual([share.a11y.states.hasPopup,share.a11y.actions.includes('expand')],['menu',true]);
 share.perform('expand');
 assert.equal(within(t.getByRole('menu',{name:'Share'})).getByRole('menuitem').a11y.name,'Mail');
 assert.equal(t.getByRole('menuitem',{name:'Share'}).a11y.states.expanded,true);
 verified(t);
 t.getByRole('menuitemradio',{name:'Dark'}).perform('click');await t.settle();
 assert.equal(radio.value,'b');assert.equal(t.queryByRole('menu'),null);
 verified(t);t.dispose();
});

test('Checkbox, Switch, RadioGroup: checked states (mixed → checked), required, disabled; perform and keys agree',()=>{
 const t=renderTest(()=>[
  Checkbox({use:[a11y({label:'All'})],defaultChecked:'indeterminate',required:true,children:Checkbox.Indicator({children:'-'})}),
  Checkbox({disabled:true,children:'Locked'}),
  Switch({children:['Wi-Fi',Switch.Thumb({})]}),
  RadioGroup({use:[a11y({label:'Size'})],defaultValue:'s',orientation:'horizontal',children:[RadioGroup.Item({value:'s',children:'Small'}),RadioGroup.Item({value:'l',children:'Large'})]}),
 ],{accessibility:true});
 const all=t.getByRole('checkbox',{name:'All'});
 assert.deepEqual([all.a11y.states.checked,all.a11y.states.required],['mixed',true]);
 all.perform('click');assert.equal(t.getByRole('checkbox',{name:'All'}).a11y.states.checked,true);
 all.key(' ');assert.equal(t.getByRole('checkbox',{name:'All',checked:false}).a11y.states.checked,false);
 assert.deepEqual(t.getByRole('checkbox',{name:'Locked'}).a11y.states.disabled,true);
 assert.equal(t.getByRole('checkbox',{name:'Locked'}).perform('click'),false);
 const wifi=t.getByRole('switch',{name:'Wi-Fi'});wifi.perform('click');assert.equal(wifi.a11y.states.checked,true);wifi.click();assert.equal(wifi.a11y.states.checked,false);
 const group=t.getByRole('radiogroup',{name:'Size'});assert.equal(group.a11y.states.orientation,'horizontal');
 within(group).getByRole('radio',{name:'Large'}).perform('click');
 assert.deepEqual(within(group).getAllByRole('radio').map(r=>[r.a11y.name,r.a11y.states.checked]),[['Small',false],['Large',true]]);
 assert.equal(t.accessibilityTree(),`- window
  - checkbox "All" [unchecked] [required]
  - checkbox "Locked" [unchecked] [disabled]
  - switch "Wi-Fi" [unchecked]
  - radiogroup "Size"
    - radio "Small" [unchecked]
    - radio "Large" [checked]`);
 verified(t);t.dispose();
});

test('Tabs: selected tab, panel named by its tab, other panels hidden; Collapsible: expanded and content hidden; Separator',()=>{
 const t=renderTest(()=>[
  Tabs({defaultValue:'a',children:[Tabs.List({use:[a11y({label:'Sections'})],children:[Tabs.Trigger({value:'a',children:'Alpha'}),Tabs.Trigger({value:'b',children:'Beta'})]}),
   Tabs.Content({value:'a',children:'A body'}),Tabs.Content({value:'b',keepMounted:true,children:'B body'})]}),
  Collapsible({children:[Collapsible.Trigger({children:'More'}),Collapsible.Content({keepMounted:true,children:'Details'})]}),
  Separator({}),Separator({orientation:'vertical'}),Separator({decorative:true}),
 ],{accessibility:true});
 assert.equal(t.getByRole('tablist',{name:'Sections'}).a11y.states.orientation,'horizontal');
 assert.equal(t.getByRole('tab',{selected:true}).a11y.name,'Alpha');
 assert.equal(t.getByRole('tabpanel').a11y.name,'Alpha');
 assert.equal(t.getByRole('tabpanel',{name:'Beta',hidden:true}).a11y.hidden,true);
 t.getByRole('tab',{name:'Beta'}).perform('click');
 assert.deepEqual(t.queryAllByRole('tab',{selected:true}).map(n=>n.a11y.name),['Beta']);
 assert.equal(t.getByRole('tabpanel').a11y.name,'Beta');
 const more=t.getByRole('button',{name:'More'});
 assert.equal(t.queryByText('Details'),null);
 assert.equal(more.perform('collapse'),false,'already collapsed');
 assert.equal(more.perform('expand'),true);assert.equal(more.a11y.states.expanded,true);t.getByText('Details');
 assert.deepEqual(more.a11y.actions,['focus','click','collapse']);
 assert.deepEqual(t.getAllByRole('separator').map(s=>s.a11y.states.orientation??'horizontal'),['horizontal','vertical']);
 assert.equal(t.accessibilityTree(),`- window
  - tablist "Sections"
    - tab "Alpha"
    - tab "Beta" [selected]
  - tabpanel "Beta"
    - text "B body"
  - button "More" [expanded]
  - text "Details"
  - separator
  - separator`);
 verified(t);t.dispose();
});

test('Toaster and toast(): a "Notifications" region, each toast a polite atomic status announced once when it appears',()=>{
 let toast;
 const t=renderTest(()=>(toast=toasts(),Toaster({})),{accessibility:true});
 toast.show('Saved',{description:'All changes stored'});
 const status=t.getByRole('status');
 assert.deepEqual([status.a11y.states.live,status.a11y.states.atomic],['polite',true]);
 assert.equal(t.getByRole('region',{name:'Notifications'}).a11y.role,'region');
 assert.equal(within(status).getByRole('button',{name:'Close'}).a11y.name,'Close');
 assert.deepEqual(t.announcements(),[],'polite: after 120 ms of quiet');
 t.advance(120);
 assert.deepEqual(t.announcements(),[{text:'Saved All changes stored Close',politeness:'polite'}]);
 within(status).getByRole('button',{name:'Close'}).perform('click');
 assert.equal(t.queryByRole('status'),null);
 verified(t);toast.dismiss();t.dispose();
});

test('tooltip: role tooltip named by its content, the trigger described by it while shown',()=>{
 const t=renderTest(()=>Button({use:tooltip('Saves the file'),children:'Save'}));
 const save=t.getByRole('button',{name:'Save'});
 save.focus();
 assert.equal(t.getByRole('tooltip').a11y.name,'Saves the file');
 assert.equal(t.getByRole('button',{name:'Save'}).a11y.description,'Saves the file');
 save.blur();assert.equal(t.getByRole('button',{name:'Save'}).a11y.description,'');
 t.dispose();
});

test('NavigationStack Sheet: the top entry is a modal dialog (Q11)',()=>{
 const stack=signal(['home']);
 const t=renderTest(()=>NavigationStack({get entries(){return stack.value;},scene:Sheet,key:e=>e,children:e=>Text({children:e})}));
 assert.equal(t.queryByRole('dialog'),null);
 stack.value=['home','detail'];
 const sheet=t.getByRole('dialog');assert.equal(sheet.a11y.states.modal,true);assert.equal(within(sheet).getByText('detail').a11y.role,'text');
 t.dispose();
});

test('aria-* props reach component parts; components without a default name stay unnamed',()=>{
 const t=renderTest(()=>[Checkbox({use:[a11y({describedBy:'hint'})],children:'Terms'}),Text({id:'hint',children:'Required to continue'}),View({use:[a11y({role:'toolbar'})],children:Button({children:'B'})})]);
 assert.equal(t.getByRole('checkbox',{name:'Terms'}).a11y.description,'Required to continue');
 assert.equal(t.getByRole('toolbar').a11y.name,'');
 t.dispose();
});

// verify() compares what the platform was told with the tree as it is. The element has no text and another parent: the text of one that
// goes, and its siblings, are looked at again anyway.
test('what an element without a text is to others, a name, a description, a panel, goes with it and comes with the next one of its id',()=>{
 const on=signal(true),part=(id,label)=>View({id,use:a11y({label})});
 const t=renderTest(()=>[View({children:Button({use:[a11y({labelledBy:'name',describedBy:'hint',controls:'panel'})],children:'own'})}),
  View({children:expression(()=>on.value?View({children:[part('name','one'),part('hint','more'),View({id:'panel'})]}):null)})],{accessibility:true});
 t.window.root.host.semantics.verify();
 for(const there of [true,false,true]){
  on.value=there;
  const {name,description}=t.getByRole('button').a11y;
  assert.deepEqual([name,description],there?['one','more']:['own','']);
  assert.deepEqual(t.window.root.host.semantics.verify(),[]);
 }
 t.dispose();
});
