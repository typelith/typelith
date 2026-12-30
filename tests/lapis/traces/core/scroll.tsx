import { Scroll } from "@lapisui/core";
import { View } from "@lapisui/core";
import { signal } from "@lapisui/core/signals";
import { nativeNode } from "@lapisui/core/native";
//
// Scroll interface: reading scrollTop / scrollLeft, scrollTo / scrollBy (clamped to the scrollable range, unwritten axes unchanged),
// scrollIntoView (start / center / end / nearest, nested scroll containers, a row just added in the same handler is computed with the next frame's layout), onScroll (once per frame,
// no bubbling), overflow-x-auto and overflow-auto, the axis locked by overflow-x-hidden, clamping when content shrinks, position kept after re-render, hit testing after scrolling.
// Node interface calls and per-frame transactions match line by line on both sides (the Node compositor is a stub: smooth scrolling goes straight to the target, so the smooth part prints no onScroll).
// When For appends three rows at the end they are inserted in the new order, each before the following node.
//
import { For } from "@lapisui/core";
import { renderNativeTest, traceNodeCalls, scrollTop, scrollLeft, scrollTo, scrollBy, scrollIntoView, scrollHeight, scrollWidth, type Node } from "@lapisui/core/native-test";
const rows = signal<number[]>([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19]);
const tag = signal("a");
let list!: Node;
let strip!: Node;
let both!: Node;
let locked!: Node;
let outer!: Node;
let inner!: Node;
let deep!: Node;
const rowNodes: Node[] = [];
let quiet = false;
const log: string[] = [];
function App() {
    return (<View class="flex flex-col gap-2 p-2 w-full h-full">
      <Scroll ref={el => (list = nativeNode(el))} onScroll={(e) => {
            if (!quiet)
                log.push("scroll list " + e.currentTarget.scrollTop + " target " + ((e.target ? nativeNode(e.target) : 0) === list) + " type " + e.type);
        }} class="h-40 overflow-y-auto border">
        <For each={rows.value}>
          {(r) => (<View ref={(n) => (rowNodes[r] = nativeNode(n))} onClick={() => log.push("click row " + r)} class="h-10 shrink-0 px-2">
              {"row " + r + " " + tag.value}
            </View>)}
        </For>
      </Scroll>
      <Scroll ref={el => (strip = nativeNode(el))} onScroll={() => {
            if (!quiet)
                log.push("scroll strip " + scrollLeft(strip));
        }} class="flex flex-row gap-2 h-12 w-64 overflow-x-auto">
        <View class="w-40 h-10 shrink-0 bg-blue-100"/>
        <View class="w-40 h-10 shrink-0 bg-blue-200"/>
        <View class="w-40 h-10 shrink-0 bg-blue-300"/>
      </Scroll>
      <View ref={el => (both = nativeNode(el))} class="h-16 w-32 overflow-auto">
        <View class="w-64 h-40"/>
      </View>
      <View ref={el => (locked = nativeNode(el))} class="h-16 w-32 overflow-y-auto overflow-x-hidden">
        <View class="w-64 h-40"/>
      </View>
      <View ref={el => (outer = nativeNode(el))} class="h-24 overflow-y-auto">
        <View class="h-20"/>
        <View ref={el => (inner = nativeNode(el))} class="h-16 overflow-y-auto border-2">
          <View class="h-32"/>
          <View ref={el => (deep = nativeNode(el))} class="h-6 bg-red-200"/>
        </View>
        <View class="h-40"/>
      </View>
    </View>);
}
const app = renderNativeTest(App, { width: 320, height: 640, checksum: true });
// print the framebuffer checksum after each frame (Node uses the same compositor thread, so pixels are part of the comparison and of .expected)
function sum(): void {
    console.log("checksum " + app.checksum());
}
app.frame();
sum();
console.log("start " + scrollTop(list) + " " + scrollHeight(list) + " strip " + scrollWidth(strip));
traceNodeCalls(true);
app.traceTransactions(true);
// scrollTo: reading gives the new target; the next frame sends Animate (immediate), and that is what the compositor draws
scrollTo(list, { top: 100 });
console.log("after scrollTo " + scrollTop(list) + " left " + scrollLeft(list));
app.frame();
sum();
console.log("frame " + scrollTop(list) + " log " + JSON.stringify(log.splice(0)));
scrollBy(list, { top: 50 });
app.frame();
sum();
console.log("by " + scrollTop(list) + " log " + JSON.stringify(log.splice(0)));
// clamped
scrollTo(list, { top: 100000 });
console.log("clamped now " + scrollTop(list));
app.frame();
sum();
console.log("clamped " + scrollTop(list));
scrollTo(list, { top: -5 });
app.frame();
sum();
console.log("negative " + scrollTop(list));
// the unwritten axis does not move; two requests in one handler: the later wins
scrollTo(list, { top: 30 });
scrollTo(list, { top: 60 });
scrollTo(list, { left: 10 });
app.frame();
sum();
console.log("two " + scrollTop(list) + " " + scrollLeft(list) + " log " + JSON.stringify(log.splice(0)));
// hit testing after scrolling: (x, 130) is in row 4 of list (y offset 8 + border 1)
app.click(40, 130);
console.log("hit log " + JSON.stringify(log.splice(0)));
// scrollIntoView
scrollIntoView(rowNodes[10]!);
app.frame();
sum();
console.log("into start " + scrollTop(list));
scrollIntoView(rowNodes[10]!, { block: "nearest" });
app.frame();
sum();
console.log("into nearest (visible) " + scrollTop(list));
scrollIntoView(rowNodes[2]!, { block: "nearest" });
app.frame();
sum();
console.log("into nearest (above) " + scrollTop(list));
scrollIntoView(rowNodes[12]!, { block: "nearest" });
app.frame();
sum();
console.log("into nearest (below) " + scrollTop(list));
scrollIntoView(rowNodes[8]!, { block: "center" });
app.frame();
sum();
console.log("into center " + scrollTop(list));
scrollIntoView(rowNodes[8]!, { block: "end" });
app.frame();
sum();
console.log("into end " + scrollTop(list));
log.splice(0);
// nested: both inner and outer scroll
scrollIntoView(deep, { block: "start" });
app.frame();
sum();
console.log("nested inner " + scrollTop(inner) + " outer " + scrollTop(outer));
// horizontal: overflow-x-auto; overflow-auto both axes; overflow-x-hidden locks x
scrollTo(strip, { left: 1000 });
scrollTo(both, { left: 40, top: 30 });
scrollTo(locked, { left: 40, top: 30 });
app.frame();
sum();
console.log("strip " + scrollLeft(strip) + " both " + scrollLeft(both) + " " + scrollTop(both) + " locked " + scrollLeft(locked) + " " + scrollTop(locked));
console.log("log " + JSON.stringify(log.splice(0)));
// smooth scrolling (a 300 ms curve on the compositor thread; the Node stub jumps to the target)
quiet = true;
traceNodeCalls(false);
app.traceTransactions(false);
scrollTo(list, { top: 200, behavior: "smooth" });
app.frame();
sum();
app.recordTransactions(true);
console.log("smooth tx " + JSON.stringify(app.lastTransaction().map((r) => r.op + " " + r.v.join(" "))));
app.advance(400);
sum();
quiet = false;
traceNodeCalls(true);
app.traceTransactions(true);
console.log("smooth " + scrollTop(list));
// re-render (every row's text changed): position unchanged
(tag.value = "b");
app.frame();
sum();
console.log("rerender " + scrollTop(list));
// add a row and scroll to it in the same handler: computed with the next frame's layout
(rows.value = [...rows.value, 20, 21, 22]);
scrollIntoView(rowNodes[19]!, { block: "end" });
app.frame();
sum();
console.log("grown " + scrollHeight(list) + " into new " + scrollTop(list));
// content shrinks: the position is clamped to the new maximum
quiet = true;
(rows.value = [0, 1, 2, 3, 4, 5]);
app.frame();
sum();
app.frame();
sum();
quiet = false;
console.log("shrunk " + scrollHeight(list) + " pos " + scrollTop(list));
(rows.value = []);
app.frame();
sum();
console.log("empty " + scrollTop(list));
// not a scroll container: reads 0, requests do nothing
scrollTo(deep, { top: 10 });
console.log("not a scroller " + scrollTop(deep));
app.frame();
sum();
app.stop();
