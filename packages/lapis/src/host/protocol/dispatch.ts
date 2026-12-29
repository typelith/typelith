import type { Element, Event, PointerType, StaticRange, WheelPhase } from '../../dom/dom-types.js';
import type { UiEventName as Name } from './contract.js';
import { bubbles, cancelable } from '../../dom/events.js';

/** Wire order for the compositor listener mask. Gestures and editor events stay in TS. */
export const enum ListenerMaskBit {
  Click = 0,
  PointerEnter = 1,
  PointerLeave = 2,
  PointerDown = 3,
  PointerUp = 4,
  PointerMove = 5,
  DblClick = 6,
  ContextMenu = 7,
  Wheel = 8,
  KeyDown = 9,
  KeyUp = 10,
  Focus = 11,
  Blur = 12,
  FocusIn = 13,
  FocusOut = 14,
  /** A scroll container's position changed (once per frame). Does not bubble. */
  Scroll = 15,
  /** An image finished decoding / failed. Do not bubble. */
  Load = 16,
  Error = 17,
  PointerCancel = 18,
}

const EVENT_CODE:Record<Name,number>={click:0,pointerenter:1,pointerleave:2,pointerdown:3,pointerup:4,pointermove:5,dblclick:6,contextmenu:7,wheel:8,keydown:9,keyup:10,focus:11,blur:12,focusin:13,focusout:14,scroll:15,load:16,error:17,pointercancel:18,
  input:-1,change:-1,beforeinput:-1,compositionstart:-1,compositionupdate:-1,compositionend:-1,selectionchange:-1,copy:-1,cut:-1,paste:-1,
  gesturestart:-1,gesturechange:-1,gestureend:-1};

export function eventCode(kind: Name): number { return EVENT_CODE[kind]; }
const NAMES: readonly Name[] = ['click','pointerenter','pointerleave','pointerdown','pointerup','pointermove','dblclick','contextmenu','wheel','keydown','keyup','focus','blur','focusin','focusout','scroll','load','error','pointercancel'];
export function eventType(code: number): Name { return NAMES[code]!; }

export interface EditEventInit { data:string|null; inputType:string; isComposing:boolean; start:number; end:number }
export interface GestureInit { scale:number; rotation:number; clientX:number; clientY:number; canceled:boolean }

/** A single object follows the dispatch path. Resolve handles to stable elements before listeners can remove them. */
export class NativeEvent implements Event<Element | null> {
  target: Element | null = null;
  currentTarget: Element | null = null;
  relatedTarget: Element | null = null;
  readonly bubbles: boolean;
  cancelable: boolean;
  defaultPrevented = false;
  stopped = false;
  immediate = false;
  offsetX = 0; offsetY = 0; clientX = 0; clientY = 0;
  button = 0; buttons = 0; detail = 0;
  pointerId = 1; pointerType: PointerType = 'mouse'; isPrimary = true;
  pressure = 0; width = 1; height = 1;
  deltaX = 0; deltaY = 0; deltaZ = 0; deltaMode = 0; precise = false; phase: WheelPhase = 'none';
  key = ''; code = ''; repeat = false;
  scale = 1; rotation = 0; canceled = false;
  data: string | null = null; inputType = ''; isComposing = false;
  readonly clipboardData = null;
  private readonly edit: EditEventInit | null;
  constructor(readonly type: Name, readonly node: number, readonly timeStamp: number,
              readonly modifiers: number, init: EditEventInit | GestureInit | null = null) {
    this.bubbles = bubbles(type);
    this.cancelable = cancelable(type);
    this.edit = init !== null && 'inputType' in init ? init : null;
    if (init !== null && 'scale' in init) {
      this.scale = init.scale; this.rotation = init.rotation; this.canceled = init.canceled;
      this.clientX = init.clientX; this.clientY = init.clientY;
    } else if (this.edit) {
      this.data = this.edit.data; this.inputType = this.edit.inputType; this.isComposing = this.edit.isComposing;
    }
  }
  get shiftKey(): boolean { return (this.modifiers & 1) !== 0; }
  get ctrlKey(): boolean { return (this.modifiers & 2) !== 0; }
  get altKey(): boolean { return (this.modifiers & 4) !== 0; }
  get metaKey(): boolean { return (this.modifiers & 8) !== 0; }
  getTargetRanges(): readonly StaticRange[] {
    const i = this.edit;
    return i === null ? [] : [{startOffset:i.start, endOffset:i.end, collapsed:i.start===i.end}];
  }
  stopPropagation(): void { this.stopped = true; }
  stopImmediatePropagation(): void { this.immediate = this.stopped = true; }
  preventDefault(): void { if (this.cancelable) this.defaultPrevented = true; }
}

export function newEvent(code: number, node: number, time: number, mods: number): NativeEvent {
  return new NativeEvent(eventType(code), node, time, mods);
}
