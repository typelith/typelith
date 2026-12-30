import { Dialog } from "@lapisui/primitives";
import { View, Input, Show, a11y } from "@lapisui/core";
import { Button } from "@lapisui/primitives/button";
import { signal } from "@lapisui/core/signals";
// Keyboard focus: Tab / Shift+Tab order (positive tabIndex first, 0 in document order, -1 / disabled /
// hidden skipped, aria-disabled kept), a scroll container that overflows without focusable content enters Tab order, the default focus ring appears only under focus-visible (the author's outline / ring and
// outline-none turn it off), focus() and Tab scroll the focused node into view (preventScroll does not), aria-disabled is not activated by Enter / Space / click, keyboard scrolling of scroll containers
// (arrows, PageUp / PageDown, Home / End, space; not inside inputs; not when preventDefault was called), a modal Dialog traps Tab.
import { reg, h, exact as nm, state, absX, absY } from "./trace-nodes.js";
import { renderNativeTest, focus, blur, tabOrder, isFocusable, styleField, Modifier } from "@lapisui/core/native-test";
// outline width, offset and color and ring width of the resolved style (styleField indices: the order of fields in crates/lapis/style-fields.json)
const OUTLINE_W = 76;
const OUTLINE_OFFSET = 77;
const OUTLINE_COLOR = 78;
const RING_W = 64;
function ring(name: string): string {
    const n = h(name);
    return name + " outline " + styleField(n, OUTLINE_W) + " offset " + styleField(n, OUTLINE_OFFSET) + " color " + (styleField(n, OUTLINE_COLOR) >>> 0).toString(16);
}
let clicks = 0;
let preventArrow = false;
const showDialog = signal(false);
function Modal() {
    return (<Dialog defaultOpen onOpenChange={open => { showDialog.value = open; }}><Dialog.Portal>
      <Dialog.Backdrop class="absolute inset-0 flex items-center justify-center">
      <Dialog.Popup class="flex flex-row gap-2 p-2 bg-white">
        <Button ref={reg("ok")} class="w-12 h-8">OK</Button>
        <Button ref={reg("cancel")} class="w-12 h-8">Cancel</Button>
      </Dialog.Popup>
    </Dialog.Backdrop></Dialog.Portal></Dialog>);
}
function App() {
    return (<View class="flex flex-col gap-2 p-2 w-full h-full">
      <View class="flex flex-row gap-2">
        <Button ref={reg("plain")} onClick={() => { clicks++; console.log("  plain clicked"); }} class="w-12 h-8">Plain</Button>
        <Button ref={reg("ringed")} class="w-12 h-8 focus-visible:ring-2 focus-visible:ring-red-500">Ringed</Button>
        <Button ref={reg("none")} class="w-12 h-8 outline-none">None</Button>
        <Button ref={reg("colored")} class="w-12 h-8 focus-visible:outline-green-500">Colored</Button>
        <Button use={[a11y({ disabled: "focusable" })]} ref={reg("aria")} onClick={() => { clicks++; console.log("  aria clicked"); }} class="w-12 h-8">Aria</Button>
        <Button ref={reg("off")} disabled class="w-12 h-8">Off</Button>
        <View use={[a11y({ tabIndex: 1 })]} ref={reg("first")} class="w-8 h-8"/>
        <View use={[a11y({ tabIndex: -1 })]} ref={reg("minus")} class="w-8 h-8"/>
      </View>
      <View ref={reg("list")} onKeyDown={(e) => { if (preventArrow && e.key === "ArrowDown") e.preventDefault(); }} class="h-20 overflow-y-auto flex flex-col">
        <View class="h-10 shrink-0"/>
        <View class="h-10 shrink-0"/>
        <View class="h-10 shrink-0"/>
        <View class="h-10 shrink-0"/>
        <View class="h-10 shrink-0"/>
        <View class="h-10 shrink-0"/>
      </View>
      <View ref={reg("short")} class="h-20 overflow-y-auto flex flex-col">
        <View class="h-4 shrink-0"/>
      </View>
      <View ref={reg("feed")} class="h-20 overflow-y-auto flex flex-col">
        <Button ref={reg("top")} class="h-10 shrink-0">Top</Button>
        <View class="h-40 shrink-0"/>
        <Button ref={reg("deep")} class="h-10 shrink-0">Deep</Button>
        <Input ref={reg("field")} class="h-10 shrink-0"/>
      </View>
      <Show when={showDialog.value}>
        <Modal/>
      </Show>
    </View>);
}
const app = renderNativeTest(App, { width: 600, height: 400, checksum: true });
function sum(): void {
    console.log("checksum " + app.checksum());
}
function scrolls(): void {
    console.log("scroll list " + app.scrollY(h("list")) + " feed " + app.scrollY(h("feed")));
}
app.frame();
sum();
let order = "tab order:";
for (const n of tabOrder(app.root))
    order += " " + nm(n);
console.log(order);
console.log("focusable aria " + isFocusable(h("aria")) + " off " + isFocusable(h("off")) + " list " + isFocusable(h("list")) + " short " + isFocusable(h("short")) + " feed " + isFocusable(h("feed")));
console.log("-- no focus: no ring anywhere");
console.log(ring("plain"));
console.log("-- Tab: the default ring on keyboard focus only");
app.tab();
state();
app.tab();
state();
console.log(ring("plain"));
app.frame();
sum();
console.log("-- pointer focus: no ring until a key (not a modifier) is pressed");
blur();
app.click(absX(h("plain")) + 4, absY(h("plain")) + 4);
state();
console.log(ring("plain"));
app.press("Shift");
console.log(ring("plain"));
app.press("x");
console.log(ring("plain"));
console.log("-- author ring, outline-none and an author outline color");
focus(h("ringed"), true);
console.log(ring("ringed") + " ringW " + styleField(h("ringed"), RING_W));
focus(h("none"), true);
console.log(ring("none"));
focus(h("colored"), true);
console.log(ring("colored"));
blur();
console.log(ring("colored"));
console.log("-- aria-disabled: focusable, in Tab order, not activated");
focus(h("aria"), true);
state();
app.press("Enter");
app.press(" ");
console.log("clicks " + clicks);
app.click(absX(h("aria")) + 4, absY(h("aria")) + 4);
state();
console.log("clicks " + clicks);
focus(h("plain"), true);
app.press("Enter");
console.log("clicks " + clicks);
console.log("-- Tab through the rest, then Shift+Tab back");
for (let k = 0; k < 6; k++) {
    app.tab();
    state();
}
app.tab(true);
state();
console.log("-- keyboard scrolling in a focused scroller");
focus(h("list"), true);
app.press("ArrowDown");
app.frame();
scrolls();
app.press("PageDown");
app.frame();
scrolls();
app.press("End");
app.frame();
scrolls();
app.press("ArrowUp");
app.frame();
scrolls();
app.press(" ", Modifier.Shift);
app.frame();
scrolls();
app.press("Home");
app.frame();
scrolls();
app.press(" ");
app.frame();
scrolls();
app.press("ArrowDown", Modifier.Ctrl);
app.frame();
scrolls();
preventArrow = true;
app.press("ArrowDown");
app.frame();
scrolls();
preventArrow = false;
app.press("Home");
app.frame();
console.log("-- focus scrolls into view; preventScroll does not");
focus(h("deep"), true);
app.frame();
scrolls();
focus(h("top"), true);
app.frame();
scrolls();
focus(h("deep"), true, true);
app.frame();
scrolls();
console.log("-- Tab scrolls the next element into view");
focus(h("top"), true);
app.tab();
state();
app.frame();
scrolls();
console.log("-- keys in an input do not scroll its container");
focus(h("field"), true);
app.frame();
scrolls();
app.press("ArrowUp");
app.press("Home");
app.frame();
scrolls();
console.log("-- a button inside the scroller: arrows scroll the scroller");
focus(h("top"), true);
app.frame();
app.press("ArrowDown");
app.frame();
scrolls();
console.log("-- modal dialog traps Tab");
showDialog.value = true;
app.frame();
state();
app.tab();
state();
app.tab();
state();
app.tab(true);
state();
app.press("Escape");
app.frame();
state();
app.frame();
sum();
app.stop();
