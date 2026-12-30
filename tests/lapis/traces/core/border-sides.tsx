// single side borders border-{t,r,b,l,x,y}[-N]: a written side overrides the four-side border (regardless of order); content starts at each side's inner edge, auto sizes add each side,
// the containing block of absolute positioning follows each side; a box with only a top border has the same pixels as one of the same size with a 4px color bar on top. Layout boxes and per-frame checksums match line by line between Node and native.
import { View } from "@lapisui/core";
import { signal } from "@lapisui/core/signals";
import { reg, h, absX, absY, dumpAbsolute as dump } from "./trace-nodes.js";
import { renderNativeTest, nodeH } from "@lapisui/core/native-test";
const wide = signal(true);
const asBorder = signal(true);
function App() {
    return (<View ref={reg("root")} class="flex flex-col gap-2 p-2 w-full h-full bg-white">
      <View ref={reg("tabs")} class="flex flex-row gap-2 border-b-2 border-gray-300">
        <View ref={reg("tab")} class="w-16 h-8"/>
        <View ref={reg("active")} class="w-16 h-8 border-b-4 border-blue-500"/>
      </View>
      <View ref={reg("side")} class={["w-40 p-1 border border-t-0 border-black", wide.value ? "border-l-8" : "border-l-2"]}>
        <View ref={reg("content")} class="h-6 bg-gray-300"/>
      </View>
      <View ref={reg("stage")} class="relative w-40 h-16 border-x-4 border-y-0 border-green-500">
        <View ref={reg("cover")} class="absolute inset-0 bg-blue-500"/>
        <View ref={reg("corner")} class="absolute bottom-0 right-0 w-4 h-4 bg-red-500"/>
      </View>
      <View ref={reg("probe")} class={["w-20 h-10 bg-white", asBorder.value && "border-t-4 border-red-500"]}>
        <View ref={reg("strip")} class={["h-1 bg-red-500", asBorder.value && "hidden"]}/>
      </View>
    </View>);
}
const app = renderNativeTest(App, { width: 300, height: 240, checksum: true });
app.frame();
console.log("-- single-side borders");
dump();
const start = app.checksum();
console.log("-- side border-l-2 instead of border-l-8: content moves left and widens");
wide.value = false;
app.frame();
dump();
console.log("differs from start " + (app.checksum() !== start));
wide.value = true;
app.frame();
console.log("same as start " + (app.checksum() === start));
console.log("-- border-t-4 paints exactly a 4px strip on top (the same pixels as a 4px child strip)");
const withBorder = app.checksum();
asBorder.value = false;
app.frame();
console.log("probe " + absX(h("probe")) + " " + absY(h("probe")) + " strip " + nodeH(h("strip")));
console.log("same as border-t-4 " + (app.checksum() === withBorder));
app.stop();
