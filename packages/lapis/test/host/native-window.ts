import { Button, Portal, Show, Window, signal, effect, Host, InputHost, nativeNode, renderNative } from './fixture.js';
import type { Element, Window as WindowMembers } from '../../src/dom/dom-types.js';
import * as assert from './native-assert.js';
async function flush(): Promise<void> { for (let i = 0; i < 20; i++) await Promise.resolve(); }
export async function run(): Promise<void> {

 const root=Host.createElement(1),state=InputHost.resetInput();state.root=root;InputHost.setWindowMetrics(320,200,2);
 const open=signal(false), seen: number[][] = [], clicks: string[] = []; const ids = new Map<string, number>();
 const published: WindowMembers[] = [];
 const mark = (name: string) => (el: Element | undefined): void => { if (el) ids.set(name, nativeNode(el)); };
 const app=renderNative(()=>{effect(()=>seen.push([Window.innerWidth,Window.innerHeight,Window.devicePixelRatio]));return [
  Button({ref:mark('app'),onClick:()=>clicks.push('app')}),
  Portal({children:Button({ref:mark('below')})}),
  Portal({get target(){return Window.topLayer},children:Button({ref:mark('toast')})}),
  Show({get when(){return open.value},children:Portal({modal:true,children:[Button({ref:mark('modal')}),Portal({children:Button({ref:mark('child')})})]})}),
 ];}, root, undefined, state => { published.push(state.view); return () => { published.length = 0; }; });
 assert.equal(seen.length, 1); assert.deepEqual(seen[0]!,[320,200,2]);InputHost.setWindowMetrics(640,480,2);assert.deepEqual(seen.at(-1)!,[640,480,2]);assert.equal(published[0]!.innerWidth,640);
 const hierarchy=InputHost.topLayer(),upper=InputHost.upperLayer();
 const kids=(n: number)=>{const out: number[] = [];for(let c=Host.firstChildOf(n);c;c=Host.nextSiblingOf(c))out.push(c);return out;};
 assert.deepEqual(kids(root).slice(-2),[hierarchy,upper]);
 open.value=true;
 const layerOf=(node: number)=>{let n=node;while(Host.parentOf(n)!==hierarchy&&Host.parentOf(n)!==upper)n=Host.parentOf(n);return n;};
 assert.deepEqual(kids(hierarchy),['below','modal','child'].map(name=>layerOf(ids.get(name)!)));assert.deepEqual(kids(upper),[layerOf(ids.get('toast')!)]);
 for(const name of ['app','below'])assert.equal(InputHost.filterHit(ids.get(name)!),0,name);
 for(const name of ['modal','child','toast'])assert.equal(InputHost.filterHit(ids.get(name)!),ids.get(name)!,name);
 assert.equal(InputHost.isFocusable(ids.get('app')!),false);assert.equal(InputHost.isFocusable(ids.get('modal')!),true);
 assert.deepEqual(InputHost.tabOrder(root),[ids.get('modal')!,ids.get('child')!,ids.get('toast')!]);assert.equal(Host.getAttribute(layerOf(ids.get('below')!),'aria-hidden'),'true');
 open.value=false;await flush();
 assert.equal(InputHost.filterHit(ids.get('app')!),ids.get('app')!);assert.equal(InputHost.isFocusable(ids.get('below')!),true);assert.equal(Host.getAttribute(layerOf(ids.get('below')!),'aria-hidden'),null);
 Host.dispatch(ids.get('app')!,0);assert.deepEqual(clicks,['app']);
 app.dispose();assert.equal(published.length,0);Host.remove(root);InputHost.resetInput();

}
