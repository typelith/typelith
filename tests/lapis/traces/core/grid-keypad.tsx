// CSS grid (NATIVE-GRID-1): a calculator keypad as `grid grid-cols-4 gap-2` — even tracks, col-span-2 (the C and 0 keys), row-span-2 (the + key
// takes the rows of 1-2-3 and 0-.), col-span-full (the history bar takes the whole row); switching to grid-cols-3 re-places every key.
// Node and native print the same boxes, parent-relative.
import { View } from "@lapisui/core";
import { signal } from "@lapisui/core/signals";
import { reg, dumpRelative as dump } from "./trace-nodes.js";
import { renderNativeTest } from "@lapisui/core/native-test";
const wide = signal(true);
function App() {
    return (<View class="flex flex-col p-2 w-full h-full">
      <View ref={reg("keypad")} class={["grid gap-2", wide.value ? "grid-cols-4" : "grid-cols-3"]}>
        <View ref={reg("C")} class="col-span-2 h-10"/>
        <View ref={reg("pct")} class="h-10"/>
        <View ref={reg("div")} class="h-10"/>
        <View ref={reg("7")} class="h-10"/>
        <View ref={reg("8")} class="h-10"/>
        <View ref={reg("9")} class="h-10"/>
        <View ref={reg("mul")} class="h-10"/>
        <View ref={reg("4")} class="h-10"/>
        <View ref={reg("5")} class="h-10"/>
        <View ref={reg("6")} class="h-10"/>
        <View ref={reg("sub")} class="h-10"/>
        <View ref={reg("1")} class="h-10"/>
        <View ref={reg("2")} class="h-10"/>
        <View ref={reg("3")} class="h-10"/>
        <View ref={reg("plus")} class="row-span-2"/>
        <View ref={reg("0")} class="col-span-2 h-10"/>
        <View ref={reg("dot")} class="h-10"/>
        <View ref={reg("history")} class="col-span-full h-6"/>
      </View>
    </View>);
}
const app = renderNativeTest(App, { width: 360, height: 440 });
app.frame();
console.log("-- grid-cols-4");
dump();
console.log("-- grid-cols-3");
wide.value = false;
app.frame();
dump();
