import { View, Text, Button, VirtualList, RecycleList, ref, renderNative, NativeHost, nativeNode, Host, styleField, deliverResizeObservations, getNativeHost } from './native-layout-fixture.js';
import type { VirtualListElement, ButtonElement, ViewElement } from '../../src/dom/dom-types.js';
import { FIELDS } from '../../../lapis-compiler/src/generated/style-fields.js';
import { disposeNativeSession } from '../../src/host/native/native.js';
import * as assert from './native-assert.js';
import type { Cases } from './native-cases.js';
const PINNED = 'VirtualList sticky headers are pinned and pushed by the Rust compositor; sections pass hits to rows';
const END = 'VirtualList anchor="end" asks the Rust host to pin the scroll end; other lists keep TS anchoring only';
const RECYCLED = 'RecycleList measures recycled rows on NativeHost even when a reused slot keeps its border-box size';
export const lists: Cases = { [PINNED]: () => run(PINNED), [END]: () => run(END), [RECYCLED]: () => run(RECYCLED) };
function run(only: string): void {
function test(name: string, fn: () => void): void { if (name === only) fn(); }
const key = (name: string): number => { const i = (FIELDS as readonly string[]).indexOf(name); return i <= 88 ? i : i + 7; };
const h = getNativeHost(), root = Host.createElement(1), host = new NativeHost(root);
let frames = 0;
function frame(): void {
  h.layout(root, 200, 300); deliverResizeObservations(); h.layout(root, 200, 300);
  h.generateScene(); h.commit(); assert.equal(h.step(16), ++frames);
}
function area(top: number, height: number): number {
  const node = Host.createElement(1);
  host.setStyleValue(node, 'position', 'absolute'); host.setStyleValue(node, 'top', top);
  host.setStyleValue(node, 'left', 0); host.setStyleValue(node, 'width', 200); host.setStyleValue(node, 'height', height);
  host.insert(root, node, null); return node;
}
h.start(200, 300, 0, 0xffffffff, 0); h.beginScene(root); frame();
test(PINNED,()=>{
  const zone=area(100,100),list=ref<VirtualListElement>(),headers=new Map<unknown, ButtonElement | undefined>(),rows=new Map<number, ViewElement | undefined>();
  const items=Array.from({length:12},(_,id)=>({id}));
  const app=renderNative(()=>VirtualList({each:items,size:10,overscan:40,group:x=>Math.floor(x.id/4),stickyHeaders:true,ref:list,style:{width:200,height:30},
    header:key=>Button({ref:e=>headers.set(key,e),style:{height:12,overflow:'hidden'},children:Text({children:'g'+key})}),
    children:x=>View({ref:e=>rows.set(x.id,e),style:{height:10},children:Text({children:String(x.id)})})}),zone);
  frame();frame();
  const container=nativeNode(list.value!),header=nativeNode(headers.get(0)!),inner=Host.parentOf(header),section=Host.parentOf(inner);
  assert.equal(styleField(inner,key('position')),3);assert.equal(styleField(section,key('zIndex')),1);
  assert.equal(Host.nodeH(section),52);// header 12 + 4 rows
  const owner=(n: number)=>{for(;n;n=Host.parentOf(n))if(n===header||[...rows.values()].some(r=>nativeNode(r!)===n))return n;return 0;};
  // The section covers the group's rows above them (z 1), but it is hit-transparent.
  assert.equal(owner(h.sceneHitTest(root,10,100+15)),nativeNode(rows.get(0)!));
  assert.equal(owner(h.sceneHitTest(root,10,100+5)),header);
  h.scrollTo(container,0,20,3,false,false);frame();
  assert.equal(h.anchoredAt(inner,1),100);// pinned to the scrollport top instead of 100 - 20
  assert.equal(owner(h.sceneHitTest(root,10,100+5)),header);
  h.scrollTo(container,0,45,3,false,false);frame();
  assert.equal(h.anchoredAt(inner,1),100+52-12-45);// the group end pushes it off
  app.dispose();host.remove(zone);frame();
});

test(END,()=>{
  const zone=area(0,100),end=ref<VirtualListElement>(),plain=ref<VirtualListElement>();
  const app=renderNative(()=>View({children:[
    VirtualList({each:[1,2,3],size:10,anchor:'end',ref:end,style:{height:20},children:x=>Text({children:String(x)})}),
    VirtualList({each:[1,2,3],size:10,ref:plain,style:{height:20},children:x=>Text({children:String(x)})}),
  ]}),zone);
  frame();
  const field=key('overflowAnchor');
  assert.equal(styleField(nativeNode(end.value!),field),2);assert.equal(styleField(nativeNode(plain.value!),field),1);
  assert.equal(end.value!.scrollTop,10);
  app.dispose();host.remove(zone);frame();
});

test(RECYCLED,()=>{
  const zone=area(0,100),list=ref<VirtualListElement>();
  const items=Array.from({length:40},(_,id)=>({id}));
  const app=renderNative(()=>RecycleList({each:items,by:x=>x.id,estimateSize:10,overscan:0,ref:list,style:{width:200,height:40},
    children:item=>Text({style:{height:20},children:String(item.value.id)})}),zone);
  frame();frame();
  const content=Host.firstChildOf(nativeNode(list.value!));
  const initialH=Host.nodeH(content);
  assert.ok(initialH>400);
  // Scroll far past the initial window so every mounted row is a recycled slot with the same 200x20 border-box.
  list.value!.scrollToIndex(25);
  frame();
  assert.ok(Host.nodeH(content)>initialH);
  app.dispose();host.remove(zone);frame();
});

host.dispose(); Host.remove(root); disposeNativeSession();
}
