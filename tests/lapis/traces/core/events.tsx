import type { MouseEvent, KeyboardEvent, FocusEvent, WheelEvent } from "@lapisui/core";
import { View, a11y, contextMenu, focusWithin, press } from "@lapisui/core";
import { Button } from "@lapisui/primitives/button";
import { signal } from "@lapisui/core/signals";
import { nativeNode } from "@lapisui/core/native";
//
// Events and focus: the event object (target / currentTarget / local and window coordinates / key / modifiers / detail), bubbling from the target to the root,
// stopPropagation, preventDefault (focus on pointerdown, wheel scrolling, Tab, keyboard activation of buttons, the click of releasing Space), pointerdown / up / move,
// pointer capture, contextmenu, dblclick, wheel; focus: tabindex (positive first, 0, -1 outside Tab order), Tab / Shift+Tab, disabled and hidden skipped,
// focus() / blur(), the order and relatedTarget of focus / blur / focusin / focusout, the focus-visible heuristic (keyboard moves show it, pointer clicks do not, a later key adds it),
// Enter / Space activating buttons, Escape bubbling, removing the focused node. The event log, node interface calls and transactions match line by line between Node (hosted layer on V8) and native.
import { Show } from "@lapisui/core";
import { renderNativeTest, traceNodeCalls, focus, blur, tabOrder, nodeState, elementOf, isFocusable, Modifier, nodeW, nodeH } from "@lapisui/core/native-test";
import { reg, h, exact as nm, state, absX, absY } from "./trace-nodes.js";
function ptr(where: string, e: MouseEvent): void {
    console.log("  " + where + " " + e.type + " target " + nm(e.target ? nativeNode(e.target) : 0) + " cur " + nm(e.currentTarget ? nativeNode(e.currentTarget) : 0) + " x " + (e.clientX - (e.currentTarget?.getBoundingClientRect().x ?? 0)) + " y " + (e.clientY - (e.currentTarget?.getBoundingClientRect().y ?? 0)) + " client " + e.clientX + " " +
        e.clientY + " button " + e.button + " buttons " + e.buttons + " detail " + e.detail + " mods " + ((e.shiftKey ? 1 : 0) | (e.ctrlKey ? 2 : 0) | (e.altKey ? 4 : 0) | (e.metaKey ? 8 : 0)) + (e.shiftKey ? " shift" : "") +
        " t " + e.timeStamp);
}
function key(where: string, e: KeyboardEvent): void {
    console.log("  " + where + " " + e.type + " target " + nm(e.target ? nativeNode(e.target) : 0) + " cur " + nm(e.currentTarget ? nativeNode(e.currentTarget) : 0) + " key " + JSON.stringify(e.key) + " code " + e.code +
        " repeat " + e.repeat + " mods " + ((e.shiftKey ? 1 : 0) | (e.ctrlKey ? 2 : 0) | (e.altKey ? 4 : 0) | (e.metaKey ? 8 : 0)) + (e.ctrlKey ? " ctrl" : "") + (e.shiftKey ? " shift" : ""));
}
function fev(where: string, e: FocusEvent): void {
    console.log("  " + where + " " + e.type + " target " + nm(e.target ? nativeNode(e.target) : 0) + " cur " + nm(e.currentTarget ? nativeNode(e.currentTarget) : 0) + " related " + nm(e.relatedTarget ? nativeNode(e.relatedTarget) : 0) + " bubbles " + e.bubbles);
}
let dragId = 0;
let preventTab = false;
let preventSpaceUp = false;
let preventFocus = false;
let preventWheel = false;
let stopAtRow = false;
const showExtra = signal(true);
const clicks = signal(0);
function App() {
    return (<View ref={reg("outer")} onClick={(e) => ptr("outer", e)} onKeyDown={(e) => key("outer", e)} use={[focusWithin({ onFocusIn: (e) => fev("outer", e), onFocusOut: (e) => fev("outer", e) }), contextMenu({ onOpen: (p) => ptr("outer", p.event as MouseEvent) })]} class="flex flex-col gap-2 p-2 w-full h-full">
      <View ref={reg("bar")} onPointerDown={(e) => ptr("bar", e)} onClick={(e) => ptr("bar", e)} class="flex flex-row gap-2">
        <Button ref={reg("one")} onClick={(e) => {
            ptr("one", e);
            (clicks.value = clicks.value + 1);
        }} onFocus={(e) => fev("one", e)} onBlur={(e) => fev("one", e)} onKeyUp={(e) => {
            key("one", e);
            if (preventSpaceUp && e.key === " ")
                e.preventDefault();
        }} class="w-16 h-8 bg-white focus:bg-slate-100 focus-visible:ring-2">
          One
        </Button>
        <Button use={[a11y({ tabIndex: 2 })]} ref={reg("two")} onClick={() => console.log("  two clicked (no event parameter)")} onFocus={(e) => fev("two", e)} class="w-16 h-8">
          Two
        </Button>
        <Button ref={reg("three")} disabled onClick={(e) => ptr("three", e)} class="w-16 h-8">
          Three
        </Button>
        <View use={[a11y({ tabIndex: 0 })]} ref={reg("four")} onKeyDown={(e) => {
            key("four", e);
            if (preventTab && e.key === "Tab")
                e.preventDefault();
        }} class="w-16 h-8">
          Four
        </View>
        <View use={[a11y({ tabIndex: -1 })]} ref={reg("five")} class="w-16 h-8">
          Five
        </View>
        <Button ref={reg("hidden")} class="hidden">
          Hidden
        </Button>
        <View use={[a11y({ tabIndex: 1 })]} ref={reg("pos1")} class="w-8 h-8"/>
      </View>
      <View ref={reg("stopper")} onClick={(e) => ptr("stopper", e)} class="flex h-8">
        <View use={[a11y({ tabIndex: -1 })]} ref={reg("inner")} onClick={(e) => {
            ptr("inner", e);
            e.stopPropagation();
        }} onPointerDown={(e) => {
            ptr("inner", e);
            if (preventFocus)
                e.preventDefault();
        }} class="w-8 h-4 ml-4 mt-2"/>
      </View>
      <View ref={reg("drag")} onPointerDown={(e) => {
            ptr("drag", e);
            dragId = e.pointerId;
            e.currentTarget.setPointerCapture(dragId);
        }} onPointerMove={(e) => ptr("drag", e)} onPointerUp={(e) => ptr("drag", e)} onPointerEnter={(e) => ptr("drag", e)} onPointerLeave={(e) => ptr("drag", e)} class="h-10 w-40"/>
      <View ref={reg("list")} onWheel={(e: WheelEvent) => {
            console.log("  list wheel target " + nm(e.target ? nativeNode(e.target) : 0) + " delta " + e.deltaX + " " + e.deltaY + " x " + (e.clientX - (e.currentTarget?.getBoundingClientRect().x ?? 0)) + " y " + (e.clientY - (e.currentTarget?.getBoundingClientRect().y ?? 0)));
            if (preventWheel)
                e.preventDefault();
        }} class="h-20 overflow-y-auto flex flex-col">
        <View ref={reg("row0")} class="h-10 shrink-0"/>
        <View ref={reg("row1")} class="h-10 shrink-0"/>
        <View ref={reg("row2")} onClick={(e) => {
            ptr("row2", e);
            if (stopAtRow)
                e.stopPropagation();
        }} use={[press({ onDoublePress: (e) => ptr("row2", e) }), contextMenu({ onOpen: (p) => ptr("row2", p.event as MouseEvent) })]} class="h-10 shrink-0"/>
        <View ref={reg("row3")} class="h-10 shrink-0"/>
      </View>
      <View class="flex flex-row">
        <Show when={showExtra.value}>
          <Button ref={reg("extra")} onBlur={(e) => fev("extra", e)} class="w-16 h-8">
            Extra
          </Button>
        </Show>
      </View>
    </View>);
}
function cx(n: number): number {
    return absX(n) + nodeW(n) / 2;
}
function cy(n: number): number {
    return absY(n) + nodeH(n) / 2;
}
const app = renderNativeTest(App, { width: 400, height: 320, checksum: true });
// print the framebuffer checksum after each frame (Node uses the same compositor thread, so pixels are part of the comparison and of .expected)
function sum(): void {
    console.log("checksum " + app.checksum());
}
app.frame();
sum();
let order = "tab order:";
for (const n of tabOrder(app.root))
    order += " " + nm(n);
console.log(order);
console.log("focusable three " + isFocusable(h("three")) + " five " + isFocusable(h("five")) + " hidden " + isFocusable(h("hidden")) + " bar " + isFocusable(h("bar")));
console.log("-- Tab through, then Shift+Tab");
for (let k = 0; k < 6; k++) {
    app.tab();
    state();
}
app.tab(true);
state();
app.tab(true);
state();
console.log("-- traced: focus ring moves (node calls and transactions)");
traceNodeCalls(true);
app.traceTransactions(true);
focus(h("one"));
app.frame();
sum();
app.tab();
app.frame();
sum();
traceNodeCalls(false);
app.traceTransactions(false);
state();
console.log("-- Tab prevented by a keydown handler");
focus(h("four"));
preventTab = true;
app.tab();
state();
preventTab = false;
console.log("-- Escape bubbles from four");
app.press("Escape");
console.log("-- Enter and Space activate the focused button");
focus(h("one"));
app.press("Enter");
app.key(true, " ");
console.log("one active " + ((nodeState(h("one")) & 2) !== 0));
app.key(true, " ");
app.key(false, " ");
console.log("one active " + ((nodeState(h("one")) & 2) !== 0) + " clicks " + clicks.value);
preventSpaceUp = true;
app.press(" ");
preventSpaceUp = false;
console.log("clicks after a prevented Space keyup " + clicks.value);
console.log("-- modifiers and repeat");
app.press("a", Modifier.Ctrl);
app.key(true, "Shift");
app.key(true, "Z");
app.key(true, "Z");
app.key(false, "Z");
app.key(false, "Shift");
app.type("q1 ");
console.log("clicks after typing a space " + clicks.value);
console.log("-- pointer focus: no focus-visible until a key is pressed");
app.click(cx(h("two")), cy(h("two")));
state();
app.press("x");
state();
console.log("-- click on the disabled button: focus goes nowhere, no click");
app.click(cx(h("three")), cy(h("three")));
state();
console.log("-- pointerdown on a tabIndex=-1 view focuses it");
app.click(cx(h("inner")), cy(h("inner")));
state();
console.log("-- pointerdown preventDefault keeps the focus");
focus(h("one"), true);
preventFocus = true;
app.click(cx(h("inner")) + 2, cy(h("inner")));
preventFocus = false;
state();
console.log("-- click on a non-focusable area blurs");
app.click(390, 60);
state();
console.log("-- drag with pointer capture");
app.pointerDown(absX(h("drag")) + 5, absY(h("drag")) + 5);
console.log("captured " + elementOf(h("drag")).hasPointerCapture(dragId));
app.move(absX(h("drag")) + 30, absY(h("drag")) + 6);
app.move(380, 300);
app.pointerUp(380, 305);
console.log("captured after up " + elementOf(h("drag")).hasPointerCapture(dragId));
app.move(390, 310);
console.log("-- wheel: prevented, then scrolls");
app.move(cx(h("list")), absY(h("list")) + 5);
preventWheel = true;
app.wheel(0, 30);
app.advance(200);
sum();
console.log("scrollY " + app.scrollY(h("list")));
preventWheel = false;
app.wheel(0, 30);
app.advance(300);
sum();
console.log("scrollY " + app.scrollY(h("list")));
console.log("-- click a scrolled row: local coordinates follow the scroll");
app.click(absX(h("row2")) + 7, absY(h("list")) + 60);
stopAtRow = true;
app.click(absX(h("row2")) + 7, absY(h("list")) + 60);
stopAtRow = false;
app.advance(600);
sum();
console.log("-- double click, context menu (pointer and keyboard)");
app.dblClick(absX(h("row2")) + 9, absY(h("list")) + 60);
app.contextMenu(absX(h("row2")) + 9, absY(h("list")) + 60);
focus(h("one"));
app.press("ContextMenu");
app.press("F10", Modifier.Shift);
console.log("-- programmatic focus and blur");
focus(h("three"));
state();
focus(h("five"));
state();
blur(h("one"));
state();
blur();
state();
console.log("-- removing the focused node");
focus(h("extra"));
state();
(showExtra.value = false);
app.frame();
sum();
state();
app.tab();
state();
app.stop();
