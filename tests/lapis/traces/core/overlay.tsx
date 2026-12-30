import { Dialog, anchor, dismiss } from "@lapisui/primitives";
import { hitThrough } from "@lapisui/core/bridge";
import { View, Text } from "@lapisui/core";
import { Button } from "@lapisui/primitives/button";
import { signal } from "@lapisui/core/signals";
import { nativeNode } from "@lapisui/core/native";
//
// Overlays: Portal (top level, later ones on top), Popover (anchored, flipping, edge clamping, following scroll; close requests from an outside press / Escape,
// pressing the anchor is not outside), a non-interactive tooltip (hit testing passes through), Dialog (modal: outside is inert, Tab trapped inside, Escape, clicking the backdrop, focus restored on close),
// a Popover inside a dialog (Escape closes only the topmost). Node interface calls, per-frame transactions and the event log match line by line on both sides.
// Uses an explicit Portal and a focusable Dialog.Popup and records layer nodes, attributes and focus changes.
import { For, Show, Portal } from "@lapisui/core";
import { renderNativeTest, traceNodeCalls, screenX, screenY, activeElement, scrollTo, type Node, elementOf } from "@lapisui/core/native-test";
const menu = signal(false);
const low = signal(false);
const edge = signal(false);
const rowTip = signal(false);
const rowMenu = signal(false);
const dialog = signal(false);
const inner = signal(false);
const toasts = signal<string[]>([]);
const log: string[] = [];
let menuBtn!: Node;
let menuBox!: Node;
let lowBtn!: Node;
let lowBox!: Node;
let edgeBtn!: Node;
let edgeBox!: Node;
let list!: Node;
let row3!: Node;
let rowBox!: Node;
let tip!: Node;
let openBtn!: Node;
let okBtn!: Node;
let cancelBtn!: Node;
let moreBtn!: Node;
let backdrop!: Node;
let behind!: Node;
const items = ["New", "Open", "Save"];
function App() {
    return (<View class="relative w-full h-full p-2 flex flex-col gap-2">
      <View class="flex flex-row gap-2">
        <Button ref={el => (menuBtn = nativeNode(el))} onClick={() => {
            log.push("menu button");
            (menu.value = !menu.value);
        }} class="h-8 w-20 border">Menu</Button>
        <Button ref={el => (openBtn = nativeNode(el))} onClick={() => (dialog.value = true)} class="h-8 w-20 border">Dialog</Button>
        <Button ref={el => (behind = nativeNode(el))} onClick={() => log.push("behind clicked")} class="h-8 w-20 border">Behind</Button>
      </View>
      <Show when={menu.value}>
        <Portal><View ref={el => (menuBox = nativeNode(el))} class="flex flex-col w-32 p-1 bg-white border rounded shadow-md" use={[anchor(elementOf(menuBtn), {}), dismiss((r) => {
            log.push("menu dismiss " + r);
            (menu.value = false);
        }, { inside: () => [elementOf(menuBtn)] })]}>
            <For each={items}>
              {(it) => <Button onClick={() => {
                log.push("item " + it);
                (menu.value = false);
            }} class="h-6 px-2">{it}</Button>}
            </For>
          </View></Portal>
      </Show>
      <View ref={el => (list = nativeNode(el))} class="h-24 overflow-y-auto border">
        <View class="h-10 shrink-0"/>
        <View class="h-10 shrink-0"/>
        <View class="h-10 shrink-0"/>
        <View ref={el => (row3 = nativeNode(el))} onPointerEnter={() => (rowTip.value = true)} onPointerLeave={() => (rowTip.value = false)} onClick={() => (rowMenu.value = !rowMenu.value)} class="h-10 shrink-0 px-2">row 3</View>
        <View class="h-10 shrink-0"/>
        <View class="h-10 shrink-0"/>
      </View>
      <Show when={rowTip.value}>
        <Portal><View ref={el => (tip = nativeNode(el))} class="w-24 h-6 bg-gray-800 text-white text-xs" use={[anchor(elementOf(row3), {placement: "right"}), hitThrough]}>tip</View></Portal>
      </Show>
      <Show when={rowMenu.value}>
        <Portal><View ref={el => (rowBox = nativeNode(el))} class="w-20 h-12 bg-white border" use={[anchor(elementOf(row3), {placement: "bottom-end", offset: 2}), dismiss(() => (rowMenu.value = false), { inside: () => [elementOf(row3)] })]}/></Portal>
      </Show>
      <View class="absolute bottom-2 left-2 flex flex-row gap-2">
        <Button ref={el => (lowBtn = nativeNode(el))} onClick={() => (low.value = true)} class="h-8 w-16 border">Low</Button>
      </View>
      <View class="absolute top-12 right-0">
        <Button ref={el => (edgeBtn = nativeNode(el))} onClick={() => (edge.value = true)} class="h-8 w-8 border">E</Button>
      </View>
      <Show when={low.value}>
        <Portal><View ref={el => (lowBox = nativeNode(el))} class="w-24 h-20 bg-white border" use={[anchor(elementOf(lowBtn), {}), dismiss(() => (low.value = false), { inside: () => [elementOf(lowBtn)] })]}/></Portal>
      </Show>
      <Show when={edge.value}>
        <Portal><View ref={el => (edgeBox = nativeNode(el))} class="w-40 h-10 bg-white border" use={[anchor(elementOf(edgeBtn), {placement: "bottom-start"}), dismiss(() => (edge.value = false), { inside: () => [elementOf(edgeBtn)] })]}/></Portal>
      </Show>
      <Dialog open={dialog.value} onOpenChange={open => { if (!inner.value) dialog.value = open; }}>
        <Dialog.Portal>
          <Dialog.Backdrop ref={el => (backdrop = nativeNode(el))} class="absolute inset-0 flex items-center justify-center bg-black/40">
            <Dialog.Popup onPointerDownOutside={() => log.push("dialog dismiss outside")} onEscapeKeyDown={() => log.push("dialog dismiss escape")} onKeyDown={(e) => log.push("panel key " + e.key)} class="flex flex-col gap-2 w-48 p-3 bg-white rounded-lg">
              <Text>Delete?</Text>
              <View class="flex flex-row gap-2">
                <Button ref={el => (cancelBtn = nativeNode(el))} onClick={() => (dialog.value = false)} class="h-8 w-16 border">Cancel</Button>
                <Button ref={el => (okBtn = nativeNode(el))} onClick={() => {
            log.push("ok");
            (dialog.value = false);
        }} class="h-8 w-16 border">OK</Button>
                <Button ref={el => (moreBtn = nativeNode(el))} onClick={() => (inner.value = true)} class="h-8 w-8 border">v</Button>
              </View>
            </Dialog.Popup>
          </Dialog.Backdrop>
        </Dialog.Portal>
      </Dialog>
      <Show when={inner.value}>
        <Portal><View class="w-20 h-8 bg-white border" use={[anchor(elementOf(moreBtn), {}), dismiss((r) => {
            log.push("inner dismiss " + r);
            (inner.value = false);
        }, { inside: () => [elementOf(moreBtn)] })]}/></Portal>
      </Show>
      <View class="hidden">
        <For each={toasts.value}>
          {(t) => (<Portal>
              <View onClick={() => log.push("toast " + t)} class="absolute top-2 right-2 w-32 h-8 bg-green-100 border">{t}</View>
            </Portal>)}
        </For>
      </View>
    </View>);
}
function at(n: Node): string {
    return screenX(n) + "," + screenY(n);
}
function flush(what: string): void {
    console.log(what + " " + JSON.stringify(log.splice(0)) + " focus " + activeElement());
}
const app = renderNativeTest(App, { width: 360, height: 320, checksum: true });
// print the framebuffer checksum after each frame (Node uses the same compositor thread, so pixels are part of the comparison and of .expected)
function sum(): void {
    console.log("checksum " + app.checksum());
}
app.frame();
sum();
traceNodeCalls(true);
app.traceTransactions(true);
// menu: open, positioned below the button (gap 4), click an item
app.click(20, 14);
app.frame();
sum();
console.log("menu at " + at(menuBox) + " button " + at(menuBtn));
app.click(20, 44 + 1 + 4 + 6);
app.frame();
sum();
flush("item");
// outside press closes; Escape closes; pressing the anchor is the anchor's own onClick (not outside)
app.click(20, 14);
app.frame();
sum();
app.click(300, 300);
app.frame();
sum();
flush("outside");
app.click(20, 14);
app.frame();
sum();
app.press("Escape");
app.frame();
sum();
flush("escape");
app.click(20, 14);
app.frame();
sum();
app.click(20, 14);
app.frame();
sum();
flush("anchor toggles");
// flip: the bottom button has no room and flips up; edge clamping: the right button is clamped into the viewport (margin 8)
app.click(20, 300);
app.frame();
sum();
console.log("low box " + at(lowBox) + " button " + at(lowBtn));
app.press("Escape");
app.frame();
sum();
app.click(350, 60);
app.frame();
sum();
console.log("edge box " + at(edgeBox) + " button " + at(edgeBtn));
app.press("Escape");
app.frame();
sum();
// anchored on a row in a scroll container: follows after scrolling; the tooltip is not interactive (hit testing passes through)
scrollTo(list, { top: 100 });
app.frame();
sum();
app.move(20, 49 + 120 - 100 + 5);
app.frame();
sum();
console.log("tip " + at(tip) + " row " + at(row3) + " hit under tip " + (app.hitNode(screenX(tip) + 2, screenY(tip) + 2) === tip));
app.click(20, 49 + 120 - 100 + 5);
app.frame();
sum();
console.log("row menu " + at(rowBox));
scrollTo(list, { top: 80 });
app.frame();
sum();
console.log("scrolled row " + at(row3) + " row menu " + at(rowBox) + " hit " + (app.hitNode(screenX(rowBox) + 3, screenY(rowBox) + 3) === rowBox));
app.click(300, 300);
app.frame();
sum();
app.move(300, 300);
app.frame();
sum();
flush("row");
// dialog: opened by keyboard (focus to the first button), Tab trapped inside, buttons behind are not clickable, Escape closes, focus returns to the opening button
app.tab();
app.tab();
console.log("focus opener " + (activeElement() === openBtn));
app.press("Enter");
app.frame();
sum();
console.log("dialog focus cancel " + (activeElement() === cancelBtn));
app.tab();
app.tab();
app.tab();
console.log("trapped " + (activeElement() === cancelBtn));
app.tab(true);
console.log("shift-tab wraps " + (activeElement() === moreBtn));
console.log("behind blocked " + (app.hitNode(100 + 40, 14) === backdrop));
app.click(140, 14);
app.frame();
sum();
flush("click behind");
console.log("restored after outside " + (activeElement() === openBtn));
// Popover inside a dialog: Escape closes only it (topmost), pressing again closes the dialog
app.press("Enter");
app.frame();
sum();
app.tab(true);
console.log("more " + (activeElement() === moreBtn));
app.press("Enter");
app.frame();
sum();
app.press("Escape");
app.frame();
sum();
flush("inner escape");
app.press("Escape");
app.frame();
sum();
flush("dialog escape");
console.log("restored " + (activeElement() === openBtn));
// pressing inside the panel does not close; pressing the backdrop does
app.press("Enter");
app.frame();
sum();
app.click(180, 150);
app.frame();
sum();
flush("panel click");
app.click(10, 300);
app.frame();
sum();
flush("backdrop click");
// Portal: later ones on top; the topmost is hit
(toasts.value = ["a"]);
app.frame();
sum();
(toasts.value = ["a", "b"]);
app.frame();
sum();
app.click(300, 20);
app.frame();
sum();
flush("toast");
(toasts.value = []);
app.frame();
sum();
app.stop();
