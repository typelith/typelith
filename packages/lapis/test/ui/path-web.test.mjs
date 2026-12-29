// <Path> on the Web host is an inline <svg> with one <path>.
import test from 'node:test';import assert from 'node:assert/strict';
import {Document} from './dom-fixture.mjs';
import {render,Path,path} from '../../dist/index.js';
import '../../dist/web.js';
import {composeDash} from '../../dist/host/web/web-path.js';
import {signal} from '../../dist/signals/index.js';
import {motionValue} from '../../dist/motion.js';
const find=(node,tag)=>node.tag===tag?node:node.childNodes.map(c=>find(c,tag)).find(Boolean);
const attr=(node,name)=>node.attributes.has(name)?String(node.attributes.get(name)):null;

test('web <Path>: svg box with a path, paint as presentation attributes on the svg, geometry on the path',()=>{
 const doc=new Document(),root=doc.createElement('main');doc.body.insertBefore(root,null);
 const app=render(()=>Path({class:'w-24 stroke-primary',viewBox:'0 0 100 50',preserveAspectRatio:'xMinYMid slice',d:path().moveTo(0,0).lineTo(10,0).close(),
  fill:'none',stroke:'#ff0000',strokeWidth:8,strokeLinecap:'round',strokeLinejoin:'bevel',strokeMiterlimit:3,fillRule:'evenodd',vectorEffect:'non-scaling-stroke',hitTest:'stroke'}),root);
 const svg=find(root,'svg'),p=find(svg,'path');
 assert.equal(svg.namespaceURI,'http://www.w3.org/2000/svg');assert.equal(p.namespaceURI,'http://www.w3.org/2000/svg');
 assert.equal(svg.style.overflow,'visible');
 assert.equal(attr(svg,'viewBox'),'0 0 100 50');assert.equal(attr(svg,'width'),'100');assert.equal(attr(svg,'height'),'50');
 assert.equal(attr(svg,'preserveAspectRatio'),'xMinYMid slice');
 assert.equal(attr(p,'d'),'M0 0L10 0Z');
 // paint on the <svg> (a class rule on it beats a presentation attribute; the path inherits both: §3.5)
 for(const [k,v] of [['fill','none'],['stroke','#ff0000'],['stroke-width','8'],['stroke-linecap','round'],['stroke-linejoin','bevel'],['stroke-miterlimit','3'],['fill-rule','evenodd']])assert.equal(attr(svg,k),v,k);
 assert.equal(attr(p,'fill'),null);
 assert.equal(attr(p,'vector-effect'),'non-scaling-stroke');assert.equal(attr(p,'pointer-events'),'visibleStroke');
 assert.match(svg.className.baseVal??svg.className,/stroke-primary/);
 app.dispose();assert.equal(root.childNodes.length,0);
});

test('web <Path>: strokeStart / strokeEnd map to pathLength 1 and one dash; reactive updates; untrimmed restores',()=>{
 const doc=new Document(),root=doc.createElement('main');doc.body.insertBefore(root,null);
 const end=signal(0.25),start=signal(0);
 const app=render(()=>Path({d:'M0 0H10',stroke:'#000',get strokeStart(){return start.value;},get strokeEnd(){return end.value;}}),root);
 const p=find(root,'path');
 assert.equal(attr(p,'pathLength'),'1');assert.equal(attr(p,'stroke-dasharray'),'0.25 2');assert.equal(attr(p,'stroke-dashoffset'),'0');
 start.value=0.5;end.value=0.75;
 assert.equal(attr(p,'stroke-dasharray'),'0.25 2');assert.equal(attr(p,'stroke-dashoffset'),'-0.5');
 end.value=0.25; // end < start: nothing drawn
 assert.equal(attr(p,'stroke-dasharray'),'0 2');
 start.value=0;end.value=1;
 assert.equal(attr(p,'pathLength'),null);assert.equal(attr(p,'stroke-dasharray'),null);
 app.dispose();
});

test('web <Path>: a MotionValue strokeEnd follows the value (no compositor on the Web)',()=>{
 const doc=new Document(),root=doc.createElement('main');doc.body.insertBefore(root,null);
 const v=motionValue(0.5);
 const app=render(()=>Path({d:'M0 0H10',stroke:'#000',strokeEnd:v}),root);
 const p=find(root,'path');
 assert.equal(attr(p,'stroke-dasharray'),'0.5 2');
 v.set(0.75);
 assert.equal(attr(p,'stroke-dasharray'),'0.75 2');
 app.dispose();
});

test('web <Path>: dashes alone, and dashes composed with a trim from getTotalLength()',()=>{
 const doc=new Document(),root=doc.createElement('main');doc.body.insertBefore(root,null);
 const end=signal(1);
 const app=render(()=>Path({d:'M0 0H100',stroke:'#000',strokeDasharray:[10,5],strokeDashoffset:2,get strokeEnd(){return end.value;}}),root);
 const p=find(root,'path');
 assert.equal(attr(p,'stroke-dasharray'),'10 5');assert.equal(attr(p,'stroke-dashoffset'),'2');
 p.getTotalLength=()=>100;
 end.value=0.5;
 // dashes of [10, 5] shifted by 2 inside [0, 50]: on 0–8, 13–23, 28–38, 43–50
 assert.equal(attr(p,'stroke-dasharray'),'0 0 8 5 10 5 10 5 7 51');assert.equal(attr(p,'pathLength'),null);
 app.dispose();
});

test('composeDash keeps the on / off phase and covers the whole length',()=>{
 assert.deepEqual(composeDash([4,4],0,0,8,8),[0,0,4,5]);
 // starts after 0: a zero-length leading dash
 assert.deepEqual(composeDash([2,2],0,1,4,4),[0,1,1,3]);
 // nothing in the window: no dash at all
 assert.deepEqual(composeDash([1,9],0,5,8,10),[0,11]);
 // odd pattern repeats (SVG)
 assert.deepEqual(composeDash([3],0,0,9,9),[0,0,3,3,3,1]);
});

test('web <Path>: hitSlop adds a transparent stroke-only copy of the path',()=>{
 const doc=new Document(),root=doc.createElement('main');doc.body.insertBefore(root,null);
 const app=render(()=>Path({d:'M0 0L10 10',stroke:'#000',strokeWidth:2,hitSlop:6}),root);
 const svg=find(root,'svg');const paths=svg.childNodes.filter(n=>n.tag==='path');
 assert.equal(paths.length,2);
 const slop=paths[1];
 assert.equal(attr(slop,'d'),'M0 0L10 10');assert.equal(attr(slop,'stroke'),'transparent');assert.equal(attr(slop,'stroke-width'),'14');assert.equal(attr(slop,'pointer-events'),'stroke');
 app.dispose();
});

test('trimmed dashes follow the length of the path when only its geometry changes',()=>{
 const doc=new Document(),root=doc.createElement('main');doc.body.insertBefore(root,null);
 const create=doc.createElementNS.bind(doc);
 doc.createElementNS=(ns,tag)=>{const node=create(ns,tag);node.getTotalLength=()=>Number(/H(\d+)/.exec(attr(node,'d')??'')?.[1]??0);return node;};
 const length=signal(100),trim=to=>Path({d:'M0 0H'+to,stroke:'#000',strokeDasharray:[10,10],strokeEnd:.5});
 const dash=(fn)=>{const app=render(fn,root),out=attr(find(root,'path'),'stroke-dasharray');app.dispose();return out;};
 const app=render(()=>Path({get d(){return 'M0 0H'+length.value;},stroke:'#000',strokeDasharray:[10,10],strokeEnd:.5}),root),p=find(root,'path');
 const seen=[];for(const to of [100,200,60]){length.value=to;seen.push(attr(p,'stroke-dasharray'));}
 app.dispose();
 assert.deepEqual(seen,[100,200,60].map(to=>dash(()=>trim(to))));assert.equal(new Set(seen).size,3);
});
