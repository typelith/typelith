export { View, Text, Image, Input, TextArea, Show, For, ref, Portal, portal, Window, NavigationStack } from '../../src/index.js';
export { Button } from '@lapisui/primitives';
export { rootNode, NativeHost, nativeNode } from '../../src/native.js';
import { NativeHost } from '../../src/native.js';
import { renderHost } from '../../src/runtime/runtime.js';
import type { App } from '../../src/runtime/runtime.js';
import type { Child } from '../../src/types.js';
import type { RenderOptions, WindowState } from '../../src/window/window.js';

class NodeTestHost extends NativeHost {
  private unpublish: (() => void) | undefined;
  private readonly publish: ((state: WindowState) => () => void) | undefined;
  constructor(target: number, publish?: (state: WindowState) => () => void) {
    super(target);
    this.publish = publish;
  }
  override createWindow(settings: RenderOptions): WindowState {
    const state = super.createWindow(settings);
    this.unpublish = this.publish?.(state);
    return state;
  }
  override dispose(): void {
    this.unpublish?.();
    super.dispose();
  }
}
export function renderNative(
  fn: () => Child, target: number, options?: RenderOptions, publish?: (state: WindowState) => () => void,
): App {
  return renderHost(fn, new NodeTestHost(target, publish), target, options);
}
export { WindowView } from '../../src/window/window.js';
export { signal, scope, defer, effect } from '../../src/signals/index.js';
import * as Host from '../../src/host/testing/probe.js';
export { Host };
export { ResizeObserver } from '../../src/runtime/resize.js';
export { tracked } from '../../src/signals/tracked.js';
import * as InputHost from '../../src/host/input/input.js';
export { InputHost };
export { deliverResizeObservations } from '../../src/host/window/resize.js';
export { iconNames } from '../../src/host/native/adapter.js';
export { runAnimationFrames, driveAnimationFrames, setFrameTime } from '../../src/host/window/raf.js';
import { getNativeSession } from '../../src/host/native/native.js';
export function runImageTurn():void { const callback=getNativeSession().processImages;if(typeof callback!=='function')throw new Error('Image loader was not registered');(callback as ()=>void)(); }
import { newEvent } from "../../src/host/protocol/dispatch.js";
/** A bubbling click through the shared dispatcher (Host.dispatch delivers to one node only). */
export function bubbleClick(node:number):void { InputHost.dispatchEvent(0, newEvent(0, node, 0, 0), false); }
