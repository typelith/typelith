// @lith-internals
// R2 / R3 on the testing host: the accessibility rule for rich text (transparent spans merge into one static text, links
// and other non-transparent content split it, a paragraph with such content is a Paragraph node), <Link> (role, name, focus, Enter,
// disabled, href through the app's navigation) and inline components between two runs.
import test from 'node:test';import assert from 'node:assert/strict';
import { View, Text, Link, Icon, For, Show, a11y } from '../../dist/index.js';
import { Button } from '../../../lapis-primitives/dist/components/index.js';
import {renderTest} from '../../dist/testing.js';
import {signal} from '../../dist/signals/index.js';
import {expression} from '../../dist/runtime/runtime.js';

test('transparent spans merge into one static text; breaks are text; a Text inside a View is unchanged',()=>{
 const t=renderTest(()=>[
  Text({id:'p',children:['你好 ',Text({class:'font-bold',children:'世界'}),'。']}),
  Text({class:'whitespace-pre-line',children:['line one','\n',Text({children:['line ',Text({class:'italic',children:'two'})]})]}),
  View({children:Text({children:'plain'})}),
 ]);
 assert.equal(t.accessibilityTree(),'- window\n  - text "你好 世界。"\n  - text "line one line two"\n  - text "plain"');
 assert.deepEqual([t.getByText('你好 世界。').a11y.platformRole],['Label']);
 // nodes inside a merged paragraph are not nodes of the tree
 assert.throws(()=>t.find('text',{text:'世界'}).a11y,/not in the accessibility tree/);
 t.dispose();
});

test('a link splits the text: Label, Link, Label inside a Paragraph; the link is named by its content (spans inline)',()=>{
 const t=renderTest(()=>Text({children:['详情见 ',Link({href:'/docs',children:['设',Text({class:'font-bold',children:'计'}),'文档']}),'，或重试。']}));
 assert.equal(t.accessibilityTree(),'- window\n  - paragraph\n    - text "详情见"\n    - link "设计文档"\n    - text "，或重试。"');
 const link=t.getByRole('link',{name:'设计文档'});
 assert.deepEqual([link.a11y.platformRole,link.a11y.states.focusable,link.a11y.actions],['Link',true,['focus','click']]);
 assert.equal(t.getByRole('paragraph').a11y.platformRole,'Paragraph');
 t.dispose();
});

test('spans with a role, aria-* or handlers are their own nodes; changing a span\'s attributes re-merges incrementally',()=>{
 const named=signal(false);
 const t=renderTest(()=>Text({children:['a ',Text({use:[a11y({get label(){return named.value?'Bee':undefined;}})],children:'b'}),' c ',Text({onClick:()=>{},children:'d'})]}),{accessibility:true});
 assert.equal(t.accessibilityTree(),'- window\n  - paragraph\n    - text "a b c"\n    - text "d"');
 named.value=true;
 assert.equal(t.accessibilityTree(),'- window\n  - paragraph\n    - text "a"\n    - text "b"\n    - text "c"\n    - text "d"');
 named.value=false;
 assert.equal(t.accessibilityTree(),'- window\n  - paragraph\n    - text "a b c"\n    - text "d"');
 assert.deepEqual(t.window.root.host.semantics.verify(),[],'incremental semantics equal a fresh build');
 t.dispose();
});

test('an inline component is its own node between two runs; text changes inside a span update the merged run',()=>{
 const word=signal('world');
 const t=renderTest(()=>Text({children:['Press ',Button({children:'Add'}),' or ',Icon({use:[a11y({label:'Close'})],name:'x'}),' — hello ',Text({class:'font-bold',children:expression(()=>word.value)})]}),{accessibility:true});
 assert.equal(t.accessibilityTree(),'- window\n  - paragraph\n    - text "Press"\n    - button "Add"\n    - text "or"\n    - img "Close"\n    - text "— hello world"');
 word.value='there';
 assert.equal(t.getByRole('paragraph').a11y.role,'paragraph');
 t.getByText('— hello there');
 assert.deepEqual(t.window.root.host.semantics.verify(),[]);
 t.dispose();
});

test('links: Tab order interleaves links and buttons in document order; Enter activates a link, Space does not; disabled links are skipped',()=>{
 const log=[];
 const t=renderTest(()=>Text({children:['a ',Link({onClick:()=>log.push('one'),children:'one'}),' ',Button({onClick:()=>log.push('btn'),children:'btn'}),' ',
  Link({onClick:()=>log.push('two'),children:'two'}),' ',Link({disabled:true,onClick:()=>log.push('off'),children:'off'})]}));
 const [one,two,off]=t.getAllByRole('link',{hidden:true});
 assert.deepEqual(t.window.root.host.tabOrder(0).map(id=>t.window.root.host.nodes[id].kind),['link','view','link'],'the headless Button is a view with role button');
 one.focus();one.key(' ');assert.deepEqual(log,[]);
 one.key('Enter');assert.deepEqual(log,['one']);
 one.key('Tab');t.getByRole('button').key('Tab');two.key('Enter');assert.deepEqual(log,['one','two']);
 // disabled: aria-disabled, not focusable, not activated
 assert.deepEqual([off.a11y.states.disabled,off.a11y.states.focusable===true,off.a11y.actions],[true,false,[]]);
 off.click();off.key('Enter');assert.deepEqual(log,['one','two']);
 // the screen reader's default action
 assert.equal(two.perform('click'),true);assert.deepEqual(log,['one','two','two']);
 t.dispose();
});

test('(Q2) href: a relative link navigates through the app\'s navigation after the click; preventDefault keeps it; external ones only click',()=>{
 const log=[];
 const stop=signal(false);
 const t=renderTest(()=>Text({children:[Link({href:'/settings',onClick:e=>{log.push('click');if(stop.value)e.preventDefault();},children:'settings'}),' ',Link({href:'https://example.com/x',onClick:()=>log.push('ext'),children:'ext'})]}),{url:'/home'});
 const nav=t.window.navigation;
 const settings=t.getByRole('link',{name:'settings'});
 stop.value=true;settings.click();
 assert.equal(nav.currentEntry.url,'/home','preventDefault: no navigation');
 stop.value=false;settings.key('Enter');
 assert.equal(nav.currentEntry.url,'/settings');
 const errors=[];const original=console.error;console.error=(m)=>errors.push(String(m));
 try{t.getByRole('link',{name:'ext'}).click();}finally{console.error=original;}
 assert.equal(nav.currentEntry.url,'/settings','external: not the app navigation');
 assert.deepEqual(log,['click','click','ext']);
 assert.match(errors.join('\n'),/lith:open_url/);
 t.dispose();
});

// A screen reader on a long paragraph: what one change reads must not grow with the paragraph, or removing its lines reads it once per line.
test('removing and adding the spans of a long paragraph reads it in proportion to its length',()=>{
 const reads=n=>{
  const all=Array.from({length:n},(_,i)=>'line '+i+'\n'),items=signal(all);
  const t=renderTest(()=>Text({children:For({get each(){return items.value;},children:line=>Text({class:'italic',children:line})})}),{accessibility:true});
  const src=t.window.root.host.semantics.src,attr=src.attr;
  let count=0;
  src.attr=(node,name)=>{count++;return attr.call(src,node,name);};
  items.value=[];
  t.accessibilityTree();
  items.value=all;
  t.accessibilityTree();
  src.attr=attr;
  assert.deepEqual(t.window.root.host.semantics.verify(),[]);
  t.dispose();
  return count;
 };
 const short=reads(100),long=reads(800);
 assert.ok(long<short*16,short+' reads for 100 lines, '+long+' for 800');
});

test('a paragraph whose spans change and that is removed before the flush leaves nothing behind',()=>{
 const shown=signal(true),lines=signal(['a ','b ']);
 const t=renderTest(()=>View({children:Show({get when(){return shown.value;},children:()=>Text({children:[
  Text({onClick:()=>{},children:'go'}),For({get each(){return lines.value;},children:line=>Text({class:'italic',children:line})})]})})}),{accessibility:true});
 t.accessibilityTree();
 lines.value=['b ','c '];
 shown.value=false;
 assert.equal(t.accessibilityTree(),'- window');
 assert.deepEqual(t.window.root.host.semantics.verify(),[]);
 t.dispose();
});
