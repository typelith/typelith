import { View, Text } from "@lapisui/core";
import { signal } from "@lapisui/core/signals";
import { nativeNode } from "@lapisui/core/native";
import { renderNativeTest, traceNodeCalls, nodeX, nodeY, nodeW, nodeH, firstChildOf, type TxRecord } from "@lapisui/core/native-test";
const progress = signal(10);
const fade = signal(1);
const shift = signal(0);
const tipX = signal(12);
const open = signal(true);
let bar = 0;
let track = 0;
let tip = 0;
let label = 0;
let panel = 0;
let cut = 0;
function App() {
    return (<View class="relative flex flex-col gap-2 p-3 w-full h-full bg-slate-100">
      <View ref={(n) => (track = nativeNode(n))} class="h-3 shrink-0 rounded-full bg-slate-300">
        <View ref={(n) => (bar = nativeNode(n))} style={{ width: `${progress.value}%` }} class="h-full rounded-full bg-indigo-500 transition-all duration-200"/>
      </View>
      <Text ref={(n) => (label = nativeNode(n))} style={{ opacity: fade.value, translateX: shift.value }} class="text-sm">
        {"Progress " + progress.value + "%"}
      </Text>
      <View ref={(n) => (panel = nativeNode(n))} class={["p-2 rounded bg-white border", !open.value && "hidden"]}>
        <Text>A long sentence that wraps over several lines in a narrow panel.</Text>
      </View>
      <View class="w-32">
        <Text ref={(n) => (cut = nativeNode(n))} class="truncate">Truncated text that does not fit</Text>
      </View>
      <View class="flex flex-row flex-wrap gap-1">
        <Text class="px-2 rounded bg-white">alpha</Text>
        <Text class="px-2 rounded bg-white">beta</Text>
        <Text class="px-2 rounded bg-white">gamma</Text>
        <Text class="px-2 rounded bg-white">delta</Text>
        <Text class="px-2 rounded bg-white">epsilon</Text>
      </View>
      <View ref={(n) => (tip = nativeNode(n))} style={{ left: tipX.value, top: 4 }} class="absolute w-16 h-6 rounded bg-black text-white text-xs transition-opacity">
        tip
      </View>
    </View>);
}
traceNodeCalls(true);
const app = renderNativeTest(App, { width: 200, height: 300, checksum: true });
// print the framebuffer checksum after each frame (Node uses the same compositor thread, so pixels are part of the comparison and of .expected)
function sum(): void {
    console.log("checksum " + app.checksum());
}
app.traceTransactions(true);
function check(name: string, ok: boolean): void {
    console.log((ok ? "ok " : "FAIL ") + name);
}
// Boxes are in 1/64 px layout units (the Taffy engine): a percentage width is the exact share rounded to the
// nearest unit, so it is within half a unit of the share.
function nearUnit(got: number, want: number): boolean {
    return Math.abs(got - want) <= 1 / 128;
}
function recs(op: string, node: number): TxRecord[] {
    const g = app.groupOf(node);
    return app.lastTransaction().filter((r) => r.op === op && r.id === g);
}
function boxOf(n: number): string {
    return nodeX(n) + " " + nodeY(n) + " " + nodeW(n) + " " + nodeH(n);
}
console.log("-- mount");
app.frame();
sum();
check("bar is 10% of the track", nearUnit(nodeW(bar), nodeW(track) * 0.1));
check("tip is out of flow at left 12 top 4", nodeX(tip) === 12 && nodeY(tip) === 4);
check("label glyphs sent", recs("glyphs", firstChildOf(label)).length === 1);
const trunc = recs("glyphs", firstChildOf(cut));
check("truncate: cut with an ellipsis, last glyph inside the box", trunc.length === 1 && trunc[0]!.v[4 + (trunc[0]!.v[3]! - 1) * 3]! === 46 - 32 &&
    trunc[0]!.v[4 + (trunc[0]!.v[3]! - 1) * 3 + 1]! < nodeW(cut));
const para = recs("glyphs", firstChildOf(firstChildOf(panel)));
check("wrapped paragraph: several baselines", para.length === 1 && para[0]!.v[4 + (para[0]!.v[3]! - 1) * 3 + 2]! > para[0]!.v[4 + 2]! + 40);
console.log("panel " + boxOf(panel) + " cut " + boxOf(cut));
console.log("-- progress 10 → 60 (width transition)");
(progress.value = 60);
app.frame();
sum();
const grow = recs("box", bar);
check("bar box with a curve", grow.length === 1 && Math.abs(grow[0]!.v[2]! - nodeW(track) * 0.6) < 1 / 128 + 0.001 && grow[0]!.v[6]! === 1);
app.advance(240);
sum();
console.log("-- fade and shift the label");
(fade.value = 0.5);
(shift.value = 6);
app.frame();
sum();
const lb = recs("box", label);
check("label box: opacity 0.5, moved by 6", lb.length === 1 && lb[0]!.v[4]! === 0.5 && Math.abs(lb[0]!.v[0]! - nodeX(label)) < 0.001 && nodeX(label) === 12 + 6);
console.log("-- move the tooltip");
(tipX.value = 80);
app.frame();
sum();
check("tip moved to 80", nodeX(tip) === 80 && recs("box", tip).length === 1);
console.log("-- hide the panel (hidden: no box, instant)");
(open.value = false);
app.frame();
sum();
const hid = recs("box", panel);
check("panel hidden: opacity 0, no motion", hid.length === 1 && hid[0]!.v[4]! === 0 && hid[0]!.v[6]! === 0 && nodeH(panel) === 0);
console.log("cut after hide " + boxOf(cut));
(open.value = true);
app.frame();
sum();
check("panel back", nodeH(panel) > 0);
console.log("-- progress to 100, then remove the width override by going to 0");
(progress.value = 100);
app.advance(240);
sum();
check("bar fills the track", nodeW(bar) === nodeW(track));
app.stop();
console.log("done");
