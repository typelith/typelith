// items-baseline / self-baseline: in a row flex the first baselines of items align (text of different sizes, padded items, boxes without text synthesize from the bottom edge),
// line height is the maximum above and below the baseline; self-baseline aligns only within the baseline group; columns use start; relayout on class switch. Node boxes match line by line between Node and native.
import { View, Text } from "@lapisui/core";
import { signal } from "@lapisui/core/signals";
import { reg, dumpRelative as dump } from "./trace-nodes.js";
import { renderNativeTest } from "@lapisui/core/native-test";
const based = signal(true);
function App() {
    return (<View class="flex flex-col gap-2 p-2 w-full h-full">
      <View ref={reg("row")} class={["flex flex-row gap-2 border", based.value ? "items-baseline" : "items-center"]}>
        <Text ref={reg("small")} class="text-sm">small</Text>
        <Text ref={reg("big")} class="text-3xl">Big</Text>
        <View ref={reg("padded")} class="pt-3 text-base">
          <Text ref={reg("inner")}>padded</Text>
        </View>
        <View ref={reg("box")} class="w-6 h-6 bg-gray-300"/>
      </View>
      <View ref={reg("mixed")} class="flex flex-row gap-2 items-start h-16">
        <Text ref={reg("label")} class="self-baseline text-xs">label</Text>
        <Text ref={reg("value")} class="self-baseline text-2xl">42</Text>
        <View ref={reg("top")} class="w-4 h-4 bg-gray-300"/>
      </View>
      <View ref={reg("column")} class="flex flex-col items-baseline">
        <Text ref={reg("c1")} class="text-sm">one</Text>
        <Text ref={reg("c2")} class="text-xl">two</Text>
      </View>
    </View>);
}
const app = renderNativeTest(App, { width: 360, height: 300 });
app.frame();
console.log("-- items-baseline");
dump();
console.log("-- items-center");
based.value = false;
app.frame();
dump();
console.log("-- items-baseline again");
based.value = true;
app.frame();
dump();
app.stop();
