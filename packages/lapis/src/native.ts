import { run, runScenes, type RunOptions, type UiApp } from './host/native/app.js';
import type { WindowApp, WindowOptions, SceneFactory } from './window/surface.js';
import { NativeHost, NativeElement } from './host/native/adapter.js';
import { renderHost, onRebuild } from './runtime/runtime.js';
import { Scope, defer } from './signals/index.js';
import * as D from './host/native/session.js';
import type { Child } from './types.js';
import type { App } from './runtime/runtime.js';
import type { Element } from './dom/dom-types.js';
import type { RenderOptions } from './window/window.js';
export { NativeHost, NativeElement, iconNames } from './host/native/adapter.js';
export { requestAnimationFrame, cancelAnimationFrame } from './host/window/raf.js';
export { parseColor, keyframes } from './styling/native-style.js';
export function renderNative(fn:()=>Child,target:number,options?:RenderOptions):App{return renderHost(fn,new NativeHost(target),target,options);}
export function nativeNode(element:Element):number {if(!(element instanceof NativeElement))throw new TypeError('Expected a native Lapis element');return element.node;}
export function rootNode(fn:()=>Child,onMount?:(app:App,host:NativeHost)=>void,options?:RenderOptions):number {
  const root=D.createElement(1), host=new NativeHost(root), app=renderHost(fn,host,root,options);
  // A single child is hoisted into the caller's parent (run() inserts it); refresh() re-hoists its replacement in place. Once there was
  // not exactly one, the root itself stands there, for good.
  const hoisted=():number=>{const children=host.children(root);return children.length===1&&D.kindOf(children[0]!)!==D.MARKER?children[0]!:root;};
  let result=hoisted(),parent=0,next=0;
  host.root=result;
  onRebuild(app,{
    before:()=>{if(result!==root&&D.isValid(result)){parent=D.parentOf(result);next=D.nextSiblingOf(result);}else parent=0;},
    after:()=>{
      if(result===root)return;
      const fresh=hoisted();
      if(parent!==0&&D.isValid(parent)){
        D.insert(parent,fresh,next!==0&&D.isValid(next)&&D.parentOf(next)===parent?next:0);
        // The re-hoisted root bypasses the host: tell the accessibility semantics
        host.a11y.semantics?.inserted(parent,fresh,null);
      }
      result=fresh;host.root=fresh;
    },
  });
  if(Scope.current())defer(()=>{app.dispose();if(D.isValid(root))D.remove(root);});
  onMount?.(app,host);
  return result;
}

export function mountSurface(fn: () => Child, options: WindowOptions, step: boolean, checksum: boolean,
                      mounted: (root: App, host: NativeHost) => void): UiApp {
  const config: RunOptions = {
    width: options.width ?? 800, height: options.height ?? 600,
    clearColor: options.clearColor ?? 0xffffffff,
    mode: step ? 'step' : 'vsync', checksum,
  };
  if (options.cacheDir !== undefined) config.cacheDir = options.cacheDir;
  return run(() => rootNode(fn, mounted, options), config);
}

export function renderSelected(fn: () => Child, target: Element, options?: RenderOptions): App;
export function renderSelected(fn: () => Child, options?: WindowOptions): WindowApp;
export function renderSelected(fn: () => Child, target: Element | WindowOptions = {}, options?: RenderOptions): App {
  if (target instanceof NativeElement) return renderNative(fn, target.node, options);
  let root: App | undefined;
  const ui = mountSurface(fn, target as WindowOptions, false, false, app => { root = app; });
  let stopped = false;
  let next: Promise<void> = ui.frameAsync();
  function close(): void {
    if (stopped) return;
    stopped = true;
    ui.stop();
  }
  async function drive(): Promise<void> {
    try {
      while (!stopped && !ui.stopped) {
        await next;
        if (!stopped && !ui.stopped) next = ui.frameAsync();
      }
    } catch (error) {
      if (!stopped && !ui.stopped) throw error;
    } finally { close(); }
  }
  const windowApp: WindowApp = {
    closed: drive(), close, nextFrame: () => next, capture: (path) => ui.capture(path),
    refresh: () => root!.refresh(), dispose: close, [Symbol.dispose]: close,
    [Symbol.asyncDispose]: async () => { close(); await root![Symbol.asyncDispose](); },
  };
  return windowApp;
}

export function renderScenes(factory: SceneFactory, options: WindowOptions = {}): void {
  // runScenes already drives each surface inside its own async context.
  runScenes(id => mountSurface(factory(id), options, false, false, () => {}));
}
