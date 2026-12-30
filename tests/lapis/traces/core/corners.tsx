// Single side / single corner radius: rounded-{t,r,b,l,tl,tr,br,bl,s,e,ss,se,es,ee}-* and borderTopLeftRadius and the like in style. A written corner overrides the four-corner
// rounded-* (regardless of order); with unequal corners SetPaint carries each corner (corners in the trace), with equal corners only radius; corners longer than the side shrink as in CSS (the short bar of rounded-t-full);
// background, border, ring, shadow and the overflow-hidden clip all follow the corners. Writing-direction classes are left to right (rounded-s = rounded-l).
// Per-frame checksums and SetPaint records match line by line between Node and native.
import { View } from "@lapisui/core";
import { signal } from "@lapisui/core/signals";
import { reg, h, names } from "./trace-nodes.js";
import { renderNativeTest, formatRecord } from "@lapisui/core/native-test";
const logical = signal(true);
const inline = signal(false);
const split = signal(true);
const radius = signal(4);
const flat = signal(false);
function App() {
    return (<View ref={reg("root")} class="flex flex-col gap-2 p-2 w-full h-full bg-white">
      <View class="flex flex-row items-end gap-1 h-12">
        <View ref={reg("bar-short")} class="w-4 h-1 rounded-t-full bg-blue-500"/>
        <View ref={reg("bar-mid")} class="w-4 h-6 rounded-t-full bg-blue-500"/>
        <View ref={reg("bar-tall")} class={["w-4 h-12 bg-blue-500", flat.value ? "rounded-none" : "rounded-t-md"]}/>
      </View>
      <View ref={reg("sheet")} class="h-12 rounded-t-2xl overflow-hidden shadow-md bg-white">
        <View ref={reg("sheet-header")} class="h-6 bg-gray-300"/>
      </View>
      <View ref={reg("tab")} class="w-20 h-8 rounded-t-md border-2 border-b-0 border-gray-500 bg-gray-100"/>
      <View ref={reg("card")} class="w-20 h-8 rounded-xl rounded-tr-none ring-2 ring-blue-500 bg-white"/>
      <View ref={reg("logical")} class={["w-20 h-8 bg-red-500", logical.value ? "rounded-s-lg rounded-ee-sm" : "rounded-l-lg rounded-br-sm"]}/>
      <View ref={reg("inline")} class={["w-20 h-8 bg-green-500", !inline.value && "rounded-tl-[10px] rounded-br-[0.25rem]"]} style={{ borderTopLeftRadius: inline.value ? 10 : undefined, borderBottomRightRadius: inline.value ? "0.25rem" : undefined }}/>
      <View ref={reg("equal")} class={["w-20 h-8 bg-gray-500", split.value ? "rounded-t-lg rounded-b-lg" : "rounded-lg"]}/>
      <View ref={reg("shorthand")} style={{ borderRadius: radius.value, borderTopLeftRadius: 0 }} class="w-20 h-8 rounded-tr-3xl bg-purple-500"/>
    </View>);
}
const app = renderNativeTest(App, { width: 160, height: 420, checksum: true });
app.recordTransactions(true);
function paint(name: string): string {
    const g = app.groupOf(h(name));
    for (const r of app.lastTransaction()) if (r.op === "paint" && r.id === g) return formatRecord(r);
    return name + ": no paint";
}
app.frame();
console.log("-- paint records (unequal corners carry corners tl tr br bl)");
for (const name of names) if (name !== "root" && name !== "sheet-header") console.log(paint(name));
const start = app.checksum();
console.log("-- rounded-s-lg rounded-ee-sm is rounded-l-lg rounded-br-sm (LTR)");
logical.value = false;
app.frame();
console.log(paint("logical"));
console.log("same pixels " + (app.checksum() === start));
console.log("-- style borderTopLeftRadius / borderBottomRightRadius draw like the classes");
inline.value = true;
app.frame();
console.log(paint("inline"));
console.log("same pixels " + (app.checksum() === start));
console.log("-- four equal corners travel as radius alone: rounded-t-lg rounded-b-lg is rounded-lg");
split.value = false;
app.frame();
console.log(paint("equal"));
console.log("same pixels " + (app.checksum() === start));
console.log("-- inline borderRadius is the shorthand (over the class corner), the inline corner wins over it");
radius.value = 12;
app.frame();
console.log(paint("shorthand"));
console.log("differs " + (app.checksum() !== start));
radius.value = 4;
app.frame();
console.log("back " + (app.checksum() === start));
console.log("-- rounded-none on the tall bar: square again");
flat.value = true;
app.frame();
console.log(paint("bar-tall"));
console.log("differs " + (app.checksum() !== start));
app.stop();
