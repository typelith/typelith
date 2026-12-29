// @lith-internals
import test from 'node:test';import assert from 'node:assert/strict';
import {Document} from './dom-fixture.mjs';
import {render,Theme} from '../../dist/index.js';
import {jsx} from '../../dist/jsx-runtime.js';
import {registerWebFonts,webFontFaceCss} from '../../dist/web.js';
import {signal} from '../../dist/signals/index.js';
const tick=async()=>{for(let i=0;i<20;i++)await Promise.resolve();};
const find=(node,tag)=>node.tag===tag?node:node.childNodes.map(c=>find(c,tag)).find(Boolean);
test('Web image accepts a Vite URL verbatim and releases managed Blob URLs on replacement and disposal',async()=>{
 const doc=new Document(),root=doc.createElement('main');doc.body.insertBefore(root,null);
 const src=signal('/assets/hero-a1b2.png');
 const app=render(()=>jsx('image',{get src(){return src.value;},alt:'hero'}),root);
 const url=()=>find(root,'img').attributes.get('src');
 assert.equal(url(),'/assets/hero-a1b2.png');
 Theme.setColorScheme('dark');await tick();
 assert.equal(url(),'/assets/hero-a1b2.png');
 src.value=new Blob(['first']);await tick();
 const first=url();
 assert.match(first,/^blob:/);
 assert.equal(await (await fetch(first)).text(),'first');
 src.value='/plain.png';await tick();
 assert.equal(url(),'/plain.png');
 await assert.rejects(fetch(first));
 src.value=new Blob(['second']);await tick();
 const second=url();
 assert.equal(await (await fetch(second)).text(),'second');
 app.dispose();
 await assert.rejects(fetch(second));
 Theme.setColorScheme('system');
});

// Theme fonts are @font-face on the Web (src is Vite's font URL, font-display: swap, ranges for variable fonts); with a theme sans
// its stack is also the page default. registerWebFonts writes a <style data-lapis-fonts> and replaces its content when called again.
test('web fonts: @font-face per file with the URL handle and the metadata; :root default when the theme declares sans',()=>{
 const faces=[
  {family:'lith-font-sans',src:'/assets/AppSans-Regular-1a2b.ttf',format:'truetype',weight:'400',style:'normal',stretch:'100%'},
  {family:'lith-font-sans',src:'/assets/AppSans-Bold-3c4d.woff2',format:'woff2',weight:'700',style:'normal',stretch:'100%'},
  {family:'lith-font-display',src:'/assets/Display.woff2',format:'woff2',weight:'100 900',style:'italic',stretch:'75% 125%'},
 ];
 const css=webFontFaceCss(faces,'"lith-font-sans", ui-sans-serif, system-ui');
 assert.deepEqual(css.split('\n'),[
  '@font-face { font-family: "lith-font-sans"; src: url("/assets/AppSans-Regular-1a2b.ttf") format("truetype"); font-weight: 400; font-style: normal; font-stretch: 100%; font-display: swap; }',
  '@font-face { font-family: "lith-font-sans"; src: url("/assets/AppSans-Bold-3c4d.woff2") format("woff2"); font-weight: 700; font-style: normal; font-stretch: 100%; font-display: swap; }',
  '@font-face { font-family: "lith-font-display"; src: url("/assets/Display.woff2") format("woff2"); font-weight: 100 900; font-style: italic; font-stretch: 75% 125%; font-display: swap; }',
  ':root { font-family: "lith-font-sans", ui-sans-serif, system-ui; }',
 ]);
 assert.ok(!webFontFaceCss(faces.slice(2),'').includes(':root'),'no theme sans: the page default is untouched');
 // written into document.head; a second call replaces the same <style>
 const doc=new Document();doc.head=doc.createElement('head');
 doc.querySelector=sel=>{assert.equal(sel,'style[data-lapis-fonts]');return doc.head.childNodes.find(n=>n.hasAttribute('data-lapis-fonts'))??null;};
 doc.head.appendChild=n=>doc.head.insertBefore(n,null);
 const saved=globalThis.document;globalThis.document=doc;
 try{
  registerWebFonts(faces,'');
  assert.equal(doc.head.childNodes.length,1);
  assert.equal(doc.head.childNodes[0].tag,'style');
  assert.equal(doc.head.childNodes[0].textContent,webFontFaceCss(faces,''));
  registerWebFonts(faces.slice(0,1),'x');
  assert.equal(doc.head.childNodes.length,1,'replaced, not appended');
  assert.equal(doc.head.childNodes[0].textContent,webFontFaceCss(faces.slice(0,1),'x'));
 }finally{globalThis.document=saved;}
});
