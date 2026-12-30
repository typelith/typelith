// auto margins: the flex main axis takes the remaining space (ml-auto pushes to the end, several autos share equally, justify has no effect), centering / bottom alignment without stretching on the cross axis,
// mx-auto / mt-auto in columns, mx-auto centering a fixed-width child in a block container, inset-0 m-auto centering an absolute one; relayout on class switch. Node boxes match line by line between Node and native.
import { View } from "@lapisui/core";
import { signal } from "@lapisui/core/signals";
import { reg, dumpRelative as dump } from "./trace-nodes.js";
import { renderNativeTest } from "@lapisui/core/native-test";
const pushed = signal(true);
function App() {
    return (<View class="flex flex-col gap-2 p-2 w-full h-full">
      <View ref={reg("toolbar")} class="flex flex-row justify-center gap-2 h-10 border">
        <View ref={reg("title")} class="w-16 h-6"/>
        <View ref={reg("action")} class={["w-10 h-6", pushed.value && "ml-auto"]}/>
        <View ref={reg("menu")} class="w-10 h-6"/>
      </View>
      <View ref={reg("share")} class="flex flex-row h-10">
        <View ref={reg("mid")} class="mx-auto w-10 h-4"/>
        <View ref={reg("end")} class="ml-auto w-10 h-4"/>
      </View>
      <View ref={reg("cross")} class="flex flex-row h-16 items-stretch">
        <View ref={reg("centered")} class="my-auto w-10 h-4"/>
        <View ref={reg("bottom")} class="mt-auto w-10 h-4"/>
        <View ref={reg("unstretched")} class="my-auto w-10"/>
        <View ref={reg("stretched")} class="w-10"/>
      </View>
      <View ref={reg("column")} class="flex flex-col h-20">
        <View ref={reg("colCenter")} class="mx-auto w-20 h-4"/>
        <View ref={reg("colBottom")} class="mt-auto w-20 h-4"/>
      </View>
      <View ref={reg("block")} class="h-8">
        <View ref={reg("blockCenter")} class="mx-auto my-auto w-24 h-4"/>
      </View>
      <View ref={reg("stage")} class="relative h-20">
        <View ref={reg("dialog")} class="absolute inset-0 m-auto w-20 h-10"/>
        <View ref={reg("pin")} class="absolute inset-0 ml-auto mb-auto w-8 h-8"/>
      </View>
    </View>);
}
const app = renderNativeTest(App, { width: 360, height: 440 });
app.frame();
console.log("-- auto margins");
dump();
console.log("-- action without ml-auto: justify-center applies again");
pushed.value = false;
app.frame();
dump();
console.log("-- ml-auto back");
pushed.value = true;
app.frame();
dump();
app.stop();
