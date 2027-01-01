import type { Element } from '../../dom/dom-types.js';
import type { Child } from '../../types.js';
import type { App } from '../../runtime/runtime.js';
import type { WindowApp, WindowOptions, SceneFactory, NativeTestApp, NativeTestOptions } from '../../window/surface.js';
export { requestAnimationFrame, cancelAnimationFrame } from '../window/raf.js';
export declare function renderSelected(fn:()=>Child,target:Element,options?:import('../../window/window.js').RenderOptions):App;
export declare function renderSelected(fn: () => Child, options?: WindowOptions): WindowApp;
export declare function renderScenes(factory: SceneFactory, options?: WindowOptions): void;
export declare function renderNativeTest(fn: () => Child, options?: NativeTestOptions): NativeTestApp;
