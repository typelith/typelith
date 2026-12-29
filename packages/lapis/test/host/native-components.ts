import { View, Text, Button, nativeNode, signal, Dialog, Popover, Menu, tooltip, Host, InputHost, getNativeHost } from './native-components-fixture.js';
import type { Element } from '../../src/dom/dom-types.js';
import * as assert from './native-assert.js';
import { rowView } from './native-rows.js';

/** Every component of the cases below, closed; each case runs in a process of its own. */
function mount() {
const h=getNativeHost();

const els = new Map<string, Element | undefined>();
const mark = (name: string) => (el: Element | undefined): void => { els.set(name, el); };
const node = (name: string): number => nativeNode(els.get(name)!);
const box = (left: number, top: number, width: number, height: number) => ({position: 'absolute' as const, left, top, width, height});
const log: string[] = [];
const app=Host.renderNativeTest(()=>View({style:{width:400,height:300},children:[
 Button({ref:mark('below'),style:box(300,260,60,20),onClick:()=>log.push('below'),children:'below'}),
 Popover({get children(){return [
  Popover.Trigger({ref:mark('ptrigger'),style:box(20,20,80,20),children:'popover'}),
  Popover.Content({ref:mark('pop'),style:{width:100,height:40},children:Button({ref:mark('pin'),style:{width:50,height:20},children:'in'})}),
 ];}}),
 Popover({get children(){return [
  Popover.Trigger({ref:mark('edge'),style:box(340,270,40,20),children:'edge'}),
  Popover.Content({ref:mark('epop'),placement:'bottom-start',style:{width:100,height:40,borderRadius:10},children:['edge',Popover.Arrow({ref:mark('arrow'),style:{width:8,height:8}})]}),
 ];}}),
 Dialog({get children(){return [
  Dialog.Trigger({ref:mark('dtrigger'),style:box(20,100,80,20),children:'dialog'}),
  Dialog.Portal({children:[Dialog.Backdrop({ref:mark('overlay'),style:box(0,0,400,300)}),
    Dialog.Popup({ref:mark('dialog'),style:box(100,50,200,100),children:[Button({ref:mark('d1'),style:{width:40,height:20},children:'1'}),Button({ref:mark('d2'),style:{width:40,height:20},children:'2'})]})]}),
 ];}}),
 Menu({get children(){return [
  Menu.Trigger({ref:mark('mtrigger'),style:box(20,200,80,20),children:'menu'}),
  Menu.Content({ref:mark('menu'),style:{width:120},children:[Menu.Item({ref:mark('m1'),style:{height:20},onSelect:()=>log.push('m1'),children:'One'}),Menu.Item({ref:mark('m2'),style:{height:20},onSelect:()=>log.push('m2'),children:'Two'})]}),
 ];}}),
 Button({ref:mark('tip'),style:box(200,20,40,20),use:tooltip('hint',{delay:0,placement:'right'}),children:'tip'}),
]}), {width:400,height:300});
const frame=()=>{app.frame();app.frame();};
const open=(name: string)=>els.get(name)!==undefined&&Host.isValid(node(name))&&Host.parentOf(node(name))!==0;
const hits=(x: number,y: number,name: string)=>{for(let n=app.hitNode(x,y);n;n=Host.parentOf(n))if(n===node(name))return true;return false;};
const at=(name: string)=>[h.anchoredAt(node(name),0),h.anchoredAt(node(name),1)];
frame();
return {h,app,log,node,open,hits,at,frame};
}

export const components: Record<string, () => void> = {
  'Rows forwards its render function to Show and the mounted text follows the row signal'() {
    const rows = signal([{ label: 'before' }]);
    let label = 0;
    const app = Host.renderNativeTest(() => rowView(rows, el => { label = nativeNode(el); }));
    app.frame();
    const text = Host.firstChildOf(label);
    assert.equal(Host.textOf(text), 'before');
    rows.value = [{ label: 'after' }];
    app.frame();
    assert.equal(Host.textOf(text), 'after');
    app.stop();
  },

  'Popover: Rust anchors the content below the trigger, it is hit, Escape and an outside press close it, focus returns'() {
  const {app,log,node,open,hits,at,frame}=mount();
  app.click(30,30);frame();
  assert.ok(open('pop'));assert.deepEqual(at('pop'),[20,44]);
  assert.ok(hits(30,50,'pin'));assert.ok(hits(110,70,'pop'));
  assert.equal(InputHost.activeElement(),node('pin'));
  app.press('Escape');frame();frame();
  assert.equal(Host.getAttribute(node('ptrigger'),'aria-expanded'),'false');
  assert.equal(InputHost.activeElement(),node('ptrigger'));
  app.click(30,30);frame();assert.ok(open('pop'));
  app.click(380,150);frame();frame();
  assert.equal(Host.getAttribute(node('ptrigger'),'aria-expanded'),'false');
  assert.deepEqual(log,[]);
  app.stop();
  },

  'Popover near the window edge: Rust flips above and shifts inside the padding'() {
  const {app,node,open,hits,at,frame}=mount();
  app.click(350,280);app.frame();
  assert.equal(Host.getAttribute(node('epop'),'data-side'),'top');// the side it is on, from its first frame
  app.frame();
  assert.ok(open('epop'));
  const [x,y]=at('epop');
  assert.equal(y,270-4-40);// flipped to the top
  assert.equal(x,400-8-100);// shifted in to the 8px padding
  assert.deepEqual(at('arrow'),[340+20-4,y!+40-4]);// centered on the trigger, across the lower edge
  assert.ok(hits(360,y!+40+2,'arrow'));
  app.press('Escape');frame();frame();
  app.stop();
  },

  'modal Dialog: content below is not hit, presses on it do not close, Tab cycles inside, the Overlay press closes'() {
  const {app,log,node,open,hits,frame}=mount();
  app.click(30,110);frame();
  assert.ok(open('dialog'));
  assert.equal(Host.getAttribute(node('dialog'),'aria-modal'),'true');
  assert.equal(InputHost.activeElement(),node('d1'));
  // the overlay covers the window; with it the press is an outside press of the modal layer
  assert.ok(hits(310,270,'overlay'));assert.ok(hits(110,60,'d1'));
  assert.equal(InputHost.filterHit(node('below')),0);
  app.tab();assert.equal(InputHost.activeElement(),node('d2'));
  app.tab();assert.equal(InputHost.activeElement(),node('d1'));
  app.tab(true);assert.equal(InputHost.activeElement(),node('d2'));
  app.click(150,60);frame();assert.ok(open('dialog'));// inside
  app.click(310,270);frame();frame();
  assert.equal(Host.getAttribute(node('dtrigger'),'aria-expanded'),'false');
  assert.deepEqual(log,[]);// the press did not reach the button below
  assert.equal(InputHost.activeElement(),node('dtrigger'));
  app.click(310,270);frame();assert.deepEqual(log,['below']);
  app.stop();
  },

  'Menu: keyboard open, arrow roving and Enter select on the native input path; the list is anchored below the trigger'() {
  const {app,log,node,open,at,frame}=mount();
  app.click(30,210);frame();
  assert.ok(open('menu'));assert.deepEqual(at('menu'),[20,224]);
  app.press('ArrowDown');assert.equal(InputHost.activeElement(),node('m1'));
  app.press('ArrowDown');assert.equal(InputHost.activeElement(),node('m2'));
  app.press('ArrowDown');assert.equal(InputHost.activeElement(),node('m1'));
  app.press('Enter');frame();frame();
  assert.deepEqual(log,['m1']);assert.equal(Host.getAttribute(node('mtrigger'),'aria-expanded'),'false');
  assert.equal(InputHost.activeElement(),node('mtrigger'));
  app.stop();
  },

  'tooltip: shown on hover to the right of its trigger, hit-through, hidden on leave'() {
  const {h,app,frame}=mount();
  app.move(210,30);frame();
  const tooltipNode=(()=>{const find=(n: number): number=>{if(!n)return 0;if(Host.getAttribute(n,'role')==='tooltip')return n;for(let c=Host.firstChildOf(n);c;c=Host.nextSiblingOf(c)){const r=find(c);if(r)return r;}return 0;};return find(app.root);})();
  assert.ok(tooltipNode>0);
  assert.equal(h.anchoredAt(tooltipNode,0),200+40+4);
  assert.notEqual(app.hitNode(250,30),tooltipNode);
  app.move(10,290);frame();
  assert.equal(Host.isValid(tooltipNode)&&Host.getAttribute(tooltipNode,'role')==='tooltip'&&Host.parentOf(tooltipNode)!==0?'shown':'hidden','hidden');
  app.stop();
  },
};
