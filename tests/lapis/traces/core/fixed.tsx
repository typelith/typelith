// fixed: the containing block is the window, however deeply nested in positioned / clipping ancestors or scroll containers; boxes are in window coordinates (nodeX/nodeY) and take no part in flow layout;
// after the scroll container scrolls it stays put and is still hit (hitTest and click log); it is hit outside an overflow-hidden ancestor too (ancestors do not clip it); with all insets auto it sits at the parent's
// content start; switched to absolute it returns to the relatively positioned ancestor. Layout boxes, hitTest and the click log match line by line between Node and native.
import { View, Scroll } from "@lapisui/core";
import { signal } from "@lapisui/core/signals";
import { nativeNode } from "@lapisui/core/native";
import { renderNativeTest, hitTest, scrollTo, scrollTop, type Node } from "@lapisui/core/native-test";
import { reg, h, nearest as nm, dumpRelative as dump } from "./trace-nodes.js";
const pinned = signal(true);
let list!: Node;
function App() {
    return (<View ref={reg("root")} onClick={() => console.log("  root clicked")} class="flex flex-col gap-2 p-2 w-full h-full bg-white">
      <View ref={reg("card")} class="relative h-16 w-40 overflow-hidden bg-gray-300 p-2">
        <View ref={reg("badge")} onClick={() => console.log("  badge clicked")} class={["top-2 right-2 w-12 h-8 bg-red-500", pinned.value ? "fixed" : "absolute"]}/>
        <View ref={reg("static")} class="fixed w-6 h-6 bg-blue-500"/>
      </View>
      <Scroll ref={(el) => { list = nativeNode(el); reg("list")(el); }} class="h-24 overflow-y-auto">
        <View ref={reg("tall")} class="h-80">
          <View ref={reg("toast")} onClick={() => console.log("  toast clicked")} class="fixed bottom-2 left-2 right-2 h-6 bg-green-500"/>
        </View>
      </Scroll>
    </View>);
}
const app = renderNativeTest(App, { width: 320, height: 240 });
function probe(label: string, x: number, y: number): void {
    console.log(label + " (" + x + ", " + y + ") hit " + nm(hitTest(h("root"), x, y)));
    app.click(x, y);
}
app.frame();
console.log("-- fixed against the window");
dump();
probe("badge", 290, 15);
probe("toast", 160, 225);
probe("card", 20, 40);
console.log("-- list scrolled by 60: the toast stays and is still hit");
scrollTo(list, { top: 60 });
app.frame();
console.log("scrollTop " + scrollTop(list));
dump();
probe("toast", 160, 225);
console.log("-- badge absolute: back inside the relative card (clipped by it)");
pinned.value = false;
app.frame();
dump();
probe("badge", 290, 15);
probe("badge in card", 140, 20);
app.stop();
