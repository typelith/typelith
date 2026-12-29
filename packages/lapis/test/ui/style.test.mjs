// @lith-internals
import test from 'node:test';import assert from 'node:assert/strict';
import {View,render} from '../../dist/index.js';import {renderTest} from '../../dist/testing.js';
import {signal} from '../../dist/signals/index.js';import {Document} from './dom-fixture.mjs';
import {styleValue,webStyles} from '../../dist/styling/style.js';
import {styleTable} from '../../dist/generated/style-table.js';
import {WebHost} from '../../dist/host/web/web.js';
test('Web native keyframe IDs fail explicitly without replacing the accepted animation name',()=>{
 const doc=new Document(),host=new WebHost(doc.body),node=host.createElement('view');host.insert(doc.body,node,null);
 host.setStyleValue(node,'animationName','none');
 for(const id of [0,16,42])assert.throws(()=>host.setStyleValue(node,'animationName',id),/native keyframe IDs; use motion/);
 assert.equal(node.style.animationName,'none');host.setStyleValue(node,'animationDuration',200);assert.equal(node.style.animationName,'none');
 host.setStyleValue(node,'animationName',undefined);assert.equal(node.style.animationName,'');host.remove(node);host.dispose();
});
test('style object updates and removal preserve class and only write changed properties',()=>{
 let reads=0;const width=signal(10),opacity=signal(.5),styles=signal(undefined);
 const t=renderTest(()=>View({class:'unchanged',get style(){reads++;return styles.value??{get width(){return width.value},get opacity(){return opacity.value}}}}));
 assert.equal(reads,1,'validation and binding share one read of the style object');
 const n=t.find('view').element;let before=t.log().length;width.value=20;
 assert.deepEqual(t.log().slice(before),['setStyleValue '+n.id+' width 20']);assert.equal(n.attributes.get('class'),'unchanged');assert.equal(n.styles.opacity,.5);
 styles.value={display:'none'};assert.equal(n.styles.width,undefined);assert.equal(n.styles.display,'none');t.dispose();
 assert.throws(()=>renderTest(()=>View({style:{notSupported:1}})),/Unsupported style/);
});
test('web styles convert units, aliases and composite transform/shadow values, then remove them',()=>{
 const doc=new Document(),style=signal({width:20,opacity:.5,fontWeight:600,marginHorizontal:4,padding:8,paddingTop:2,translateX:5,rotate:90,scale:2,backgroundColor:0x112233ff,ringWidth:2,ringColor:'red',shadowColor:'black',shadowBlur:4});
 const app=render(()=>View({get style(){return style.value}}),doc.body);const node=doc.body.childNodes.find(n=>n.style.width==='20px');
 assert.equal(node.style.opacity,'0.5');assert.equal(node.style.fontWeight,'600');assert.equal(node.style.paddingTop,'2px');assert.equal(node.style.paddingLeft,'8px');assert.equal(node.style.marginRight,'4px');assert.equal(node.style.transform,'translateX(5px) rotate(90deg) scaleX(2) scaleY(2)');assert.equal(node.style.backgroundColor,'#112233ff');assert.match(node.style.boxShadow,/black/);
 style.value={height:'50%',transform:'translateY(2px)',boxShadow:'none'};assert.equal(node.style.width,'');assert.equal(node.style.height,'50%');assert.equal(node.style.transform,'translateY(2px)');assert.equal(node.style.boxShadow,'none');app.dispose();
});
test('generated style table covers units, specificity and composite defaults',()=>{
 assert.equal(styleValue('width',undefined),'');assert.equal(styleValue('width','auto'),'auto');assert.equal(styleValue('transitionDuration',200),'200ms');assert.equal(styleValue('zIndex',2),'2');
 assert.deepEqual(webStyles({paddingTop:2,padding:8,paddingVertical:4}),{paddingTop:'2px',paddingRight:'8px',paddingBottom:'4px',paddingLeft:'8px'});
 assert.deepEqual(webStyles({flex:1}),{flexGrow:'1',flexShrink:'1',flexBasis:'0%'});assert.deepEqual(webStyles({flex:'none'}),{flexGrow:'0',flexShrink:'0',flexBasis:'auto'});
 assert.deepEqual(webStyles({flexGrow:3,flex:1}),{flexGrow:'3',flexShrink:'1',flexBasis:'0%'});assert.equal(webStyles({shadowOffsetX:2}).boxShadow,'2px 0px 0px 0px transparent');assert.equal(webStyles({ringOffsetWidth:2,ringOffsetColor:'white'}).boxShadow,'0 0 0 2px white, 0 0 0 calc(2px + 0px) currentColor');
 // lineClamp: browsers clamp only a -webkit-box
 assert.deepEqual(webStyles({lineClamp:2}),{display:'-webkit-box',WebkitBoxOrient:'vertical',WebkitLineClamp:'2',overflow:'hidden'});assert.deepEqual(webStyles({lineClamp:0}),{WebkitLineClamp:'unset'});assert.equal(styleTable.lineClamp.kind,'num');
 for(const [name,entry] of Object.entries(styleTable)){assert.ok(entry.kind);assert.ok(typeof styleValue(name,1)==='string');}
});
// Single-corner radii. Logical corners map to the physical ones (native is LTR only); a corner wins over borderRadius whatever the
// order. The Web host writes only corners: with border-radius a browser sets all four (the real one: lapis-kit/test/web/overlays.mjs).
test('single-corner radii: aliases, borderRadius is the four corners',()=>{
 assert.deepEqual(webStyles({borderTopLeftRadius:10,borderRadius:4}),{borderTopLeftRadius:'10px',borderTopRightRadius:'4px',borderBottomRightRadius:'4px',borderBottomLeftRadius:'4px'});
 assert.deepEqual(webStyles({borderStartStartRadius:1,borderStartEndRadius:2,borderEndEndRadius:3,borderEndStartRadius:4}),
  {borderTopLeftRadius:'1px',borderTopRightRadius:'2px',borderBottomRightRadius:'3px',borderBottomLeftRadius:'4px'});
 assert.deepEqual(webStyles({borderTopStartRadius:1,borderTopEndRadius:2,borderBottomEndRadius:3,borderBottomStartRadius:4}),
  {borderTopLeftRadius:'1px',borderTopRightRadius:'2px',borderBottomRightRadius:'3px',borderBottomLeftRadius:'4px'});
 assert.deepEqual(webStyles({borderTopLeftRadius:'0.5rem'}),{borderTopLeftRadius:'0.5rem'});
 for(const name of ['borderTopLeftRadius','borderTopRightRadius','borderBottomRightRadius','borderBottomLeftRadius','borderStartStartRadius','borderEndStartRadius'])assert.equal(styleTable[name].kind,'abs',name);
 const doc=new Document(),host=new WebHost(doc.body),node=host.createElement('view');host.insert(doc.body,node,null);
 const writes=[];const style=node.style;node.style=new Proxy(style,{set(target,key,value){writes.push(key+'='+value);target[key]=value;return true;}});
 host.setStyleValue(node,'borderTopLeftRadius',12);host.setStyleValue(node,'borderRadius',4);
 const others=value=>['borderTopRightRadius','borderBottomRightRadius','borderBottomLeftRadius'].map(name=>name+'='+value);
 assert.deepEqual(writes,['borderTopLeftRadius=12px',...others('4px')]);
 writes.length=0;host.setStyleValue(node,'borderRadius',6);assert.deepEqual(writes,others('6px'));
 writes.length=0;host.setStyleValue(node,'borderTopLeftRadius',undefined);assert.deepEqual(writes,['borderTopLeftRadius=6px']);
 writes.length=0;host.setStyleValue(node,'borderRadius',undefined);assert.deepEqual(writes,['borderTopLeftRadius=',...others('')]);
 host.remove(node);host.dispose();
});

test('Web border shorthands keep CSS side order, elliptical corners and explicit overrides',()=>{
 const style={borderRadius:'8px 0 0 8px',borderWidth:'1px 2px 3px',borderBottomLeftRadius:5};
 assert.deepEqual(webStyles(style),{
  borderTopLeftRadius:'8px',borderTopRightRadius:'0',borderBottomRightRadius:'0',borderBottomLeftRadius:'5px',
  borderTopWidth:'1px',borderRightWidth:'2px',borderBottomWidth:'3px',borderLeftWidth:'2px',
 });
 assert.equal(webStyles({...style,borderBottomLeftRadius:undefined}).borderBottomLeftRadius,'8px');
 assert.deepEqual(webStyles({borderRadius:'calc(10% / 2) 0/2px 4px'}),{
  borderTopLeftRadius:'calc(10% / 2) 2px',borderTopRightRadius:'0 4px',
  borderBottomRightRadius:'calc(10% / 2) 2px',borderBottomLeftRadius:'0 4px',
 });
});

test('overscroll shorthand expands on Web and preserves a more specific axis',()=>{
 assert.deepEqual(styleTable.overscrollBehavior.values,['auto','contain','none']);
 assert.deepEqual(webStyles({overscrollBehaviorY:'none',overscrollBehavior:'contain'}),
   {overscrollBehaviorX:'contain',overscrollBehaviorY:'none'});
});

test('single-side border widths and interaction props (cursor, pointerEvents, userSelect, visibility) match class capabilities',()=>{
 assert.deepEqual(webStyles({borderBottomWidth:2,borderWidth:1}),{borderTopWidth:'1px',borderRightWidth:'1px',borderBottomWidth:'2px',borderLeftWidth:'1px'});
 assert.deepEqual(webStyles({borderInlineWidth:3,borderLeftWidth:1}),{borderLeftWidth:'1px',borderRightWidth:'3px'});
 assert.deepEqual(webStyles({borderBlockWidth:4,borderTopWidth:2}),{borderTopWidth:'2px',borderBottomWidth:'4px'});
 assert.deepEqual(webStyles({cursor:'grab',pointerEvents:'none',userSelect:'none',visibility:'hidden'}),
   {cursor:'grab',pointerEvents:'none',userSelect:'none',visibility:'hidden'});
 const doc=new Document(),host=new WebHost(doc.body),node=host.createElement('view');host.insert(doc.body,node,null);
 const writes=[];const style=node.style;node.style=new Proxy(style,{set(target,key,value){writes.push(key+'='+value);target[key]=value;return true;}});
 host.setStyleValue(node,'borderBottomWidth',2);host.setStyleValue(node,'borderWidth',1);
 assert.deepEqual(writes,['borderBottomWidth=2px','borderTopWidth=1px','borderRightWidth=1px','borderLeftWidth=1px']);
 host.remove(node);host.dispose();
});
