// @lith-internals
// (Web mapping): a paragraph is the outermost `Text` (a span marked data-lapis="text", a block through the base
// layer), nested `Text` stay nested inline spans, `<Break/>` is a br; the base layer is written once into the head.
import test from 'node:test';import assert from 'node:assert/strict';
import {Document} from './dom-fixture.mjs';
import {a11y,render} from '../../dist/index.js';
import {jsx} from '../../dist/jsx-runtime.js';
import {signal} from '../../dist/signals/index.js';
import '../../dist/web.js';

const kids=(n)=>n.childNodes.filter(c=>c.tag!=='#text'||c.text!=='');

test('rich text on the Web: nested spans, a newline in a pre-line paragraph, the paragraph base layer',()=>{
  const doc=new Document();doc.head=doc.createElement('head');
  const root=doc.createElement('main');doc.body.insertBefore(root,null);
  const app=render(()=>jsx('view',{children:jsx('text',{class:'p whitespace-pre-line',children:['a ',jsx('text',{class:'b',children:['b',jsx('text',{class:'c',children:'c'})]}),'\n','d']})}),root);
  const view=root.childNodes[0],p=view.childNodes[0];
  assert.equal(p.tag,'span');assert.equal(p.getAttribute('data-lapis'),'text');
  const [a,b,br,d]=kids(p);
  assert.equal(a.text,'a ');assert.equal(b.tag,'span');assert.equal(br.text,'\n');assert.equal(d.text,'d');
  // a nested Text is an inline span inside the paragraph span (the base rule only blocks a Text whose parent is not a Text)
  assert.equal(kids(b)[1].tag,'span');assert.equal(kids(b)[1].getAttribute('data-lapis'),'text');
  const styles=doc.head.childNodes.filter(n=>n.tag==='style');
  assert.equal(styles.length,1);
  assert.match(styles[0].textContent,/@layer lapis-base\{:where\(:not\(\[data-lapis="text"\],\[data-lapis="link"\]\)>:is\(\[data-lapis="text"\],\[data-lapis="link"\]\)\)\{display:block\}/);
  app.dispose();
  // a document without a head gets no base layer and no error
  const bare=new Document(),r2=bare.createElement('main');bare.body.insertBefore(r2,null);
  const app2=render(()=>jsx('text',{children:'x'}),r2);
  assert.equal(r2.childNodes[0].getAttribute('data-lapis'),'text');
  app2.dispose();
});

// (Q6): a Link is an `a` (role link + tabindex 0 until it has an href; disabled keeps the href aside), an element inside
// a Text / Link is an inline component marked data-lapis-inline (no wrapper), its display class / written display maps to the inline one.
test('rich text on the Web: links are a elements, inline components are marked, not wrapped',()=>{
  const doc=new Document();doc.head=doc.createElement('head');
  const root=doc.createElement('main');doc.body.insertBefore(root,null);
  let clicks=0;
  const app=render(()=>jsx('text',{children:[
    'see ',jsx('link',{href:'/docs',children:'docs'}),' or ',jsx('link',{onClick:()=>clicks++,children:'retry'}),' ',jsx('link',{href:'/x',disabled:true,children:'off'}),
    ' press ',jsx('button',{class:'flex',children:'Add'}),jsx('view',{style:{display:'flex'}}),jsx('text',{children:'span'}),
  ]}),root);
  const p=root.childNodes[0];
  const [,docs,,retry,,off,,button,box,span]=kids(p);
  assert.equal(docs.tag,'a');assert.equal(docs.getAttribute('href'),'/docs');assert.equal(docs.getAttribute('data-lapis'),'link');
  assert.equal(docs.getAttribute('role'),null,'a[href] is a link by itself');assert.equal(docs.getAttribute('tabindex'),null);
  assert.equal(retry.getAttribute('role'),'link');assert.equal(retry.getAttribute('tabindex'),'0');
  assert.deepEqual([off.getAttribute('href'),off.getAttribute('aria-disabled'),off.getAttribute('tabindex')],[null,'true','-1']);
  // components: the elements themselves, marked; a written display: flex becomes inline-flex
  assert.equal(button.tag,'button');assert.equal(button.getAttribute('data-lapis-inline'),'');
  assert.equal(box.getAttribute('data-lapis-inline'),'');assert.equal(box.style.display,'inline-flex');
  assert.equal(span.getAttribute('data-lapis-inline'),null,'a nested Text is a span, not a component');
  assert.equal(docs.getAttribute('data-lapis-inline'),null);
  const css=doc.head.childNodes.filter(n=>n.tag==='style')[0].textContent;
  assert.match(css,/:where\(\[data-lapis-inline\]\)\{display:inline-block;vertical-align:baseline;position:relative\}/);
  assert.match(css,/\[data-lapis-inline\]\.flex\{display:inline-flex\}/);
  assert.match(css,/:is\(\[data-lapis="text"\],\[data-lapis="link"\]\)\)\{display:block\}/);
  app.dispose();
  assert.equal(clicks,0);
});

test('removing real disabled preserves a focusable disabled layer on links and views',()=>{
  const doc=new Document(),root=doc.createElement('main'),log=[];
  doc.body.insertBefore(root,null);
  const hard=signal(false),soft=signal(true),href=signal('/x');
  const layers=()=>[a11y({get disabled(){return soft.value?'focusable':undefined;}}),
    a11y({get disabled(){return hard.value;}})];
  const app=render(()=>jsx('view',{children:[
    jsx('link',{get href(){return href.value;},use:layers()}),
    jsx('view',{role:'button',use:layers(),onClick:()=>log.push('view')}),
  ]}),root,{links:{activate:url=>log.push(url)}});
  const [link,view]=root.childNodes[0].childNodes;
  const state=node=>['aria-disabled','tabindex','role','href'].map(name=>node.getAttribute(name));
  hard.value=true;
  assert.deepEqual(state(link),['true','-1','link',null]);
  hard.value=false;
  assert.deepEqual(state(link),['true','0','link',null]);
  assert.deepEqual(state(view),['true','0','button',null]);
  link.fire('click');view.fire('click');assert.deepEqual(log,[]);
  hard.value=true;soft.value=false;href.value='/new';
  assert.deepEqual(state(link),['true','-1','link',null]);
  assert.deepEqual(state(view),['true','-1','button',null]);
  hard.value=false;
  assert.deepEqual(state(link),[null,null,null,'/new']);
  link.fire('click');view.fire('click');assert.deepEqual(log,['/new','view']);
  app.dispose();
});

test('a click inside an aria-disabled view reaches the enabled button and link, then stops',()=>{
  const doc=new Document(),log=[],root=doc.createElement('main');doc.body.insertBefore(root,null);
  const app=render(()=>jsx('view',{onClick:()=>log.push('outer'),children:
    jsx('view',{use:a11y({disabled:'focusable'}),onClick:()=>log.push('disabled'),children:[
      jsx('button',{onClick:()=>log.push('button')}),
      jsx('link',{href:'/x',onClick:()=>log.push('link')}),
    ]})}),root,{links:{activate:href=>log.push(href)}});
  const [button,link]=root.childNodes[0].childNodes[0].childNodes;
  button.fire('click');
  assert.equal(link.fire('click').defaultPrevented,true);
  assert.deepEqual(log,['button','link','/x']);
  app.dispose();
});
test('a click on a disabled link or an aria-disabled element runs no handler, its own or outer; enabled again it does',()=>{
  const doc=new Document(),off=signal(true),log=[],root=doc.createElement('main');doc.body.insertBefore(root,null);
  const href=signal('/out');
  const app=render(()=>jsx('view',{onClick:()=>log.push('outer'),children:[
    jsx('link',{href:'/x',get disabled(){return off.value;},onClick:event=>{event.preventDefault();log.push('link');},children:jsx('text',{children:'in'})}),
    jsx('view',{role:'button',use:a11y({get disabled(){return off.value?'focusable':false;}}),onClick:()=>log.push('own')}),
    jsx('link',{get href(){return href.value;},use:a11y({get disabled(){return off.value?'focusable':false;}})})]}),root);
  const [link,own,soft]=root.childNodes[0].childNodes;
  assert.deepEqual([soft.getAttribute('href'),soft.getAttribute('tabindex')],[null,'0']);
  href.value='/new';assert.equal(soft.getAttribute('href'),null);
  const all=()=>{link.fire('click');link.childNodes[0].fire('click');own.fire('click');return log.splice(0);};
  assert.deepEqual(all(),[]);
  off.value=false;
  assert.deepEqual([soft.getAttribute('href'),soft.getAttribute('tabindex')],['/new',null]);
  assert.deepEqual(all(),['link','outer','link','outer','own','outer']);
  app.dispose();
});
