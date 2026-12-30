import { effect } from "@lapisui/core/signals";
import { setAttribute } from "@lapisui/core/bridge";
import { View, Text } from "@lapisui/core";
import { signal } from "@lapisui/core/signals";
import { nativeNode } from "@lapisui/core/native";
//
// Frames of states derived from other nodes and of static transforms: group-hover cards (unnamed and named group), peer-checked
// checkboxes and labels, the focus-within input frame (focus moved in by Tab, focus-visible:outline inside), odd / even / first / last rows (parity flips after inserting at the front),
// rotate / scale / translate (hover zoom). The framebuffer checksums of several frame PNGs (out/frames/lapis-states-*.png) are compared with golden values;
// effective styles are asserted too. Node and native output match line by line.
import { For } from "@lapisui/core";
import { renderNativeTest, styleField, nodeState2, screenX, screenY, nodeW, nodeH, type Node } from "@lapisui/core/native-test";
const checked = signal(false);
const rows = signal<readonly string[]>(["alpha", "beta", "gamma", "delta"]);
let card!: Node;
let bar!: Node;
let tag!: Node;
let box!: Node;
let label!: Node;
let field!: Node;
let grow!: Node;
function App() {
    return (<View class="flex flex-col gap-3 p-4 w-full h-full bg-white">
      <View class="flex flex-row gap-4 items-start">
        <View ref={el => (card = nativeNode(el))} class="group w-44 p-2 rounded-lg border bg-slate-50 hover:bg-white flex flex-col gap-2">
          <Text class="text-sm text-slate-500 group-hover:text-indigo-600">Group card</Text>
          <View ref={el => (bar = nativeNode(el))} class="h-2 w-8 rounded bg-slate-300 group-hover:w-24 group-hover:bg-indigo-500"/>
          <View class="group/tag flex flex-row gap-1 items-center">
            <View ref={el => (tag = nativeNode(el))} class="size-3 rounded-full bg-slate-300 group-hover/tag:bg-red-500 group-hover:ring-1 ring-slate-400"/>
            <Text class="text-xs text-slate-400">tag</Text>
          </View>
        </View>
        <View class="flex flex-row items-center gap-2">
          <View tabIndex={0} use={el => { effect(() => setAttribute(el, "checked", checked.value ? "" : null)); }} ref={el => (box = nativeNode(el))} onClick={() => (checked.value = !checked.value)} class="peer size-5 rounded border-2 border-slate-400 checked:bg-blue-500 checked:border-blue-500"/>
          <Text ref={el => (label = nativeNode(el))} class="text-sm text-slate-500 peer-checked:text-blue-600 peer-checked:font-semibold">Remember</Text>
        </View>
      </View>
      <View ref={el => (field = nativeNode(el))} class="flex flex-row items-center gap-2 h-10 px-2 rounded-md border-2 border-slate-200 focus-within:border-indigo-500 focus-within:ring-2 ring-indigo-200">
        <View tabIndex={0} class="w-32 h-6 bg-slate-100 rounded outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-400"/>
        <Text class="text-sm text-slate-400">Search</Text>
      </View>
      <View class="flex flex-col rounded border overflow-hidden">
        <For each={rows.value}>{(r) => <View class="h-6 px-2 text-sm odd:bg-slate-100 even:bg-white first:font-bold last:text-indigo-600">{r}</View>}</For>
      </View>
      <View class="flex flex-row gap-8 items-center h-12 px-4">
        <View class="size-8 rounded bg-yellow-400 rotate-45"/>
        <View ref={el => (grow = nativeNode(el))} class="size-8 rounded bg-green-500 scale-75 hover:scale-125"/>
        <View class="size-8 rounded bg-red-500 -rotate-12 translate-y-2"/>
        <View class="size-8 rounded bg-blue-500 scale-x-50 rotate-[30deg]"/>
      </View>
    </View>);
}
const app = renderNativeTest(App, { width: 360, height: 360, checksum: true });
let failures = 0;
function check(name: string, ok: boolean): void {
    if (!ok)
        failures++;
    console.log((ok ? "ok " : "FAIL ") + name);
}
function shot(name: string): void {
    app.capture("out/frames/lapis-states-" + name + ".png");
    app.frame();
    console.log("golden " + name + " " + app.checksum());
}
// effective style fields (the order of crates/lapis/style-fields.json)
const W = 6, BG = 20, COLOR = 21, WEIGHT = 29, RING_W = 64, SCALE_X = 74;
function center(n: Node): [
    number,
    number
] {
    return [screenX(n) + nodeW(n) / 2, screenY(n) + nodeH(n) / 2];
}
app.frame();
check("bar narrow before hover", styleField(bar, W) === 32);
shot("mount");
const [cx, cy] = center(card);
app.move(cx, cy);
app.frame();
check("group-hover widens the bar", styleField(bar, W) === 96 && styleField(bar, BG) === 0x6366f1ff);
check("named group/tag not hovered", styleField(tag, BG) === 0xcbd5e1ff && styleField(tag, RING_W) === 1);
const [tx, ty] = center(tag);
app.move(tx, ty);
app.frame();
check("named group/tag hovered", styleField(tag, BG) === 0xef4444ff);
shot("group-hover");
const [bx, by] = center(box);
app.click(bx, by);
app.frame();
check("checked state on the box", (nodeState2(box) & 2) !== 0);
check("peer-checked label", styleField(label, COLOR) === 0x2563ebff && styleField(label, WEIGHT) === 600);
app.move(350, 350);
shot("peer-checked");
app.tab();
app.frame();
check("field has focus-within (ring)", styleField(field, RING_W) === 2 && (nodeState2(field) & 1) !== 0);
shot("focus-within");
(rows.value = ["zero", "alpha", "beta", "gamma", "delta"]);
app.frame();
shot("rows");
const [gx, gy] = center(grow);
app.move(gx, gy);
app.frame();
check("hover:scale-125", styleField(grow, SCALE_X) === 1.25);
shot("scale-hover");
app.tab(true);
app.frame();
check("focus left the field", styleField(field, RING_W) === 0);
console.log(failures === 0 ? "ALL OK" : failures + " FAILED");
