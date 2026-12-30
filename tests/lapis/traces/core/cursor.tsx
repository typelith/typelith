// cursor-*: the window's mouse pointer is the effective cursor of the deepest element under the pointer (the capturing node while captured) (inherited as in CSS: text takes its element's,
// a child's own overrides the inherited one); hover: variants and class switches take effect the next frame, and leaving the window returns to auto. NativeTestApp.cursor matches line by line between Node and native.
import { View, Text } from "@lapisui/core";
import { signal } from "@lapisui/core/signals";
import { reg, h, nearest as nm } from "./trace-nodes.js";
import { renderNativeTest, hitTest } from "@lapisui/core/native-test";
const busy = signal(false);
function App() {
    return (<View ref={reg("root")} class="flex flex-col gap-2 p-2 w-full h-full">
      <View ref={reg("card")} class="cursor-pointer flex flex-row gap-2 w-60 h-16 p-2 bg-gray-200">
        <Text ref={reg("label")} class="w-20">Open</Text>
        <View ref={reg("field")} class="cursor-text w-20 h-8 bg-white"/>
      </View>
      <View ref={reg("handle")} class="cursor-grab hover:cursor-grabbing w-20 h-8 bg-blue-500"/>
      <View ref={reg("save")} class={["w-20 h-8 bg-green-500", busy.value ? "cursor-wait" : "cursor-default"]}/>
      <View ref={reg("hidden")} class="cursor-none w-20 h-8 bg-red-500"/>
    </View>);
}
const app = renderNativeTest(App, { width: 320, height: 240 });
app.frame();
function at(label: string, x: number, y: number): void {
    app.move(x, y);
    console.log(label + " (" + x + ", " + y + ") over " + nm(hitTest(h("root"), x, y)) + ": cursor " + app.cursor);
}
console.log("start: cursor " + app.cursor);
at("root padding", 300, 230);
at("card", 200, 20);
at("label text", 20, 20);
at("field", 110, 20);
// hover:cursor-grabbing takes effect while hovering (this frame's style)
at("handle", 10, 80);
app.frame();
console.log("handle after a frame: cursor " + app.cursor);
at("save", 10, 120);
// class switch: the pointer does not move, the next frame follows
busy.value = true;
app.frame();
console.log("save busy after a frame: cursor " + app.cursor);
busy.value = false;
app.frame();
console.log("save idle after a frame: cursor " + app.cursor);
at("cursor-none", 10, 160);
// pointer left the window: no target, back to auto
at("outside", -1, -1);
app.stop();
