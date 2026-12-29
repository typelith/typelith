// <Svg> shape trees, gradients and clipPath on the Web host —
// browser-native SVG elements; gradients / clip paths as definitions in one hidden <svg> per document.
import test from 'node:test';import assert from 'node:assert/strict';
import {Document} from './dom-fixture.mjs';
import {render,View,Path as RootPath,linearGradient,radialGradient} from '../../dist/index.js';
import {Svg,G,Circle,Ellipse,Rect,Line,Polyline,Polygon,Path,shapeD,parseTransform} from '../../dist/svg.js';
import '../../dist/web.js';
const SVG='http://www.w3.org/2000/svg';
const all=(node,tag,out=[])=>{if(node.tag===tag)out.push(node);for(const c of node.childNodes)all(c,tag,out);return out;};
const find=(node,tag)=>all(node,tag)[0];
const attr=(node,name)=>node.attributes.has(name)?String(node.attributes.get(name)):null;
const setup=()=>{const doc=new Document(),root=doc.createElement('main');doc.body.insertBefore(root,null);return {doc,root};};

test('web <Svg>: an inline svg whose children are SVG shape elements with their own geometry and paint',()=>{
 const {doc,root}=setup();
 const app=render(()=>Svg({viewBox:'0 0 120 120',class:'w-28',stroke:'#111111',strokeWidth:10,children:[
  Circle({cx:60,cy:60,r:52,class:'stroke-gray-200',fill:'none'}),
  G({transform:'rotate(-90 60 60)',strokeLinecap:'round',children:[
   Circle({cx:60,cy:60,r:52,fill:'none',strokeEnd:0.25}),
   Path({d:'M0 0L10 10',stroke:'#00ff00'}),
  ]}),
  Ellipse({cx:10,cy:20,rx:5,ry:3}),Rect({x:1,y:2,width:30,height:20,rx:4}),Line({x1:0,y1:0,x2:5,y2:5}),
  Polyline({points:[0,0,10,0,10,10]}),Polygon({points:'0,0 10,0 10,10'}),
 ]}),root);
 const svg=find(root,'svg');
 assert.equal(svg.namespaceURI,SVG);assert.equal(attr(svg,'viewBox'),'0 0 120 120');assert.equal(attr(svg,'width'),'120');
 // inherited paint is a presentation attribute on the <svg>
 assert.equal(attr(svg,'stroke'),'#111111');assert.equal(attr(svg,'stroke-width'),'10');
 const [c1,c2]=all(svg,'circle');
 assert.equal(c1.namespaceURI,SVG);assert.equal(attr(c1,'cx'),'60');assert.equal(attr(c1,'r'),'52');assert.equal(attr(c1,'fill'),'none');
 assert.match(c1.className.baseVal??c1.className,/stroke-gray-200/);
 const g=find(svg,'g');
 assert.equal(attr(g,'transform'),'rotate(-90 60 60)');assert.equal(attr(g,'stroke-linecap'),'round');
 assert.equal(c2.parentNode,g);
 // trim on a shape: pathLength 1 and one dash, as on <Path>
 assert.equal(attr(c2,'pathLength'),'1');assert.equal(attr(c2,'stroke-dasharray'),'0.25 2');
 // a <Path> inside <Svg> is a bare <path> (no wrapper svg): coordinates are the parent's user units
 const p=all(svg,'path')[0];
 assert.equal(p.parentNode,g);assert.equal(attr(p,'d'),'M0 0L10 10');assert.equal(attr(p,'stroke'),'#00ff00');
 assert.equal(all(root,'svg').length,1+0,'no nested svg for the inner Path');
 const e=find(svg,'ellipse'),r=find(svg,'rect'),l=find(svg,'line'),pl=find(svg,'polyline'),pg=find(svg,'polygon');
 assert.deepEqual([attr(e,'rx'),attr(e,'ry')],['5','3']);
 assert.deepEqual([attr(r,'x'),attr(r,'y'),attr(r,'width'),attr(r,'height'),attr(r,'rx')],['1','2','30','20','4']);
 assert.equal(attr(l,'x2'),'5');assert.equal(attr(pl,'points'),'0 0 10 0 10 10');assert.equal(attr(pg,'points'),'0,0 10,0 10,10');
 app.dispose();assert.equal(root.childNodes.length,0);
 void doc;
});

test('web <G transform>: the object form becomes a transform list about the origin',()=>{
 const {root}=setup();
 const app=render(()=>Svg({children:[G({transform:{translate:[5,6],rotate:30,scale:2,origin:[10,20]},children:[Circle({r:1})]})]}),root);
 assert.equal(attr(find(root,'g'),'transform'),'translate(15 26) rotate(30) scale(2 2) translate(-10 -20)');
 app.dispose();
});

test('web gradients: one <linearGradient> per distinct value in a hidden defs svg, referenced by url(); released with its users',()=>{
 const {doc,root}=setup();
 const area=linearGradient({x1:0,y1:0,x2:0,y2:1,stops:[[0,'#f97316cc'],[1,'#f9731600']]});
 const root2=doc.createElement('section');doc.body.insertBefore(root2,null);
 const app=render(()=>RootPath({d:'M0 0H10V10Z',fill:area}),root);
 const app2=render(()=>Svg({children:[Rect({width:10,height:10,fill:area,
  stroke:radialGradient({r:0.75,fx:0.25,spread:'reflect',units:'userSpaceOnUse',stops:[[0,'#ff0000'],[1,'#0000ff']]})})]}),root2);
 const lg=all(doc.body,'linearGradient'),rg=all(doc.body,'radialGradient');
 assert.equal(lg.length,1,'the same gradient value is defined once');assert.equal(rg.length,1);
 const id=attr(lg[0],'id');
 assert.match(id,/^lapis-g-/);
 assert.equal(attr(lg[0],'gradientUnits'),'objectBoundingBox');assert.equal(attr(lg[0],'spreadMethod'),'pad');
 assert.deepEqual(['x1','y1','x2','y2'].map(k=>attr(lg[0],k)),['0','0','0','1']);
 const stops=all(lg[0],'stop');
 assert.deepEqual(stops.map(s=>[attr(s,'offset'),attr(s,'stop-color'),attr(s,'stop-opacity')]),[['0','#f97316',String(0xcc/255)],['1','#f97316','0']]);
 // the standalone <Path> carries paint on its <svg>; the rect on itself
 assert.equal(attr(find(root,'svg'),'fill'),'url(#'+id+')');
 const rect=find(root2,'rect');
 assert.equal(attr(rect,'fill'),'url(#'+id+')');
 assert.equal(attr(rg[0],'gradientUnits'),'userSpaceOnUse');assert.equal(attr(rg[0],'spreadMethod'),'reflect');
 assert.deepEqual(['cx','cy','r','fx','fy'].map(k=>attr(rg[0],k)),['0.5','0.5','0.75','0.25','0.5']);
 assert.equal(attr(rect,'stroke'),'url(#'+attr(rg[0],'id')+')');
 // the defs live outside the app roots (document-wide ids)
 assert.equal(all(root,'linearGradient').length+all(root2,'linearGradient').length,0);
 app2.dispose();
 assert.equal(all(doc.body,'radialGradient').length,0,'released with its only user');
 assert.equal(all(doc.body,'linearGradient').length,1,'still used by the standalone <Path>');
 app.dispose();
 assert.equal(all(doc.body,'linearGradient').length,0);
});

test('web clipPath: <G> gets a <clipPath> definition, an HTML element a CSS clip-path path()',()=>{
 const {doc,root}=setup();
 const app=render(()=>View({style:{clipPath:'M0 0H50V20Z',clipRule:'evenodd'},children:[Svg({children:[G({clipPath:'M0 0H5V5Z',children:[Circle({r:3})]})]})]}),root);
 const div=root.childNodes[0];
 assert.equal(div.style['clip-path'],'path(evenodd, "M0 0H50V20Z")');
 const cp=find(doc.body,'clipPath');
 assert.equal(attr(find(cp,'path'),'d'),'M0 0H5V5Z');
 assert.equal(attr(find(root,'g'),'clip-path'),'url(#'+attr(cp,'id')+')');
 app.dispose();
 assert.equal(all(doc.body,'clipPath').length,0);
});

test('shapeD follows the SVG 2 equivalent paths (start points and direction match the browser for trims and dashes)',()=>{
 const get=o=>k=>o[k]===undefined?null:String(o[k]);
 assert.equal(shapeD('circle',get({cx:50,cy:50,r:40})),'M90 50A40 40 0 0 1 50 90A40 40 0 0 1 10 50A40 40 0 0 1 50 10A40 40 0 0 1 90 50Z');
 assert.equal(shapeD('circle',get({r:0})),'',"r = 0: not rendered");
 assert.equal(shapeD('ellipse',get({rx:4})),'M4 0A4 4 0 0 1 0 4A4 4 0 0 1 -4 0A4 4 0 0 1 0 -4A4 4 0 0 1 4 0Z','a missing ry is rx (auto)');
 assert.equal(shapeD('rect',get({x:1,y:2,width:10,height:4})),'M1 2H11V6H1Z');
 assert.equal(shapeD('rect',get({width:10,height:4,ry:5})),'M5 0H5A5 2 0 0 1 10 2V2A5 2 0 0 1 5 4H5A5 2 0 0 1 0 2V2A5 2 0 0 1 5 0Z','rx = ry, clamped to half the size');
 assert.equal(shapeD('line',get({x2:3,y2:4})),'M0 0L3 4');
 assert.equal(shapeD('polygon',get({points:'0,0 10 0 10,10 7'})),'M0 0L10 0L10 10Z','odd coordinate dropped');
 assert.equal(shapeD('polyline',get({points:'1 2'})),'','one point: not rendered');
});

test('parseTransform composes left to right as SVG and rotates about a center',()=>{
 const m=parseTransform('translate(10, 20) scale(2)');
 assert.deepEqual(m,[2,0,0,2,10,20]);
 const r=parseTransform('rotate(90 10 10)');
 const at=(x,y)=>[r[0]*x+r[2]*y+r[4],r[1]*x+r[3]*y+r[5]].map(v=>Math.round(v*1e9)/1e9);
 assert.deepEqual(at(10,10),[10,10]);assert.deepEqual(at(20,10),[10,20]);
 assert.equal(parseTransform(null),null);
 assert.deepEqual(parseTransform('matrix(1 2 3 4 5 6)'),[1,2,3,4,5,6]);
});
