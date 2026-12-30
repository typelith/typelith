import { View, a11y } from "@lapisui/core";
import { Button } from "@lapisui/primitives/button";
import type { ClassValue } from "@lapisui/core";
import { signal } from "@lapisui/core/signals";
import { nativeNode } from "@lapisui/core/native";
//
// Classes assembled at run time (including class arrays): tokens built from arrays, conditions and variables, classes passed down by components (appended after the component's own); a class not in the table warns once (stderr)
// and is ignored; the same string hits the cache the second time. Variants: active: (pressed), disabled: with disabled not taking clicks, aria-* / data-* (attributes), dark:, breakpoints
// (sm: md: max-md:), color opacity, ring. Node interface calls, per-frame transactions and style fields match line by line between Node (hosted layer on V8) and native.
import { renderNativeTest, traceNodeCalls, styleField, setDarkMode, getAttribute, nodeState, setNodeState, NodeState, nodeX, nodeY, parentOf, type TxRecord } from "@lapisui/core/native-test";
// A bg-<tone>-500 built from a variable must appear in some literal (like Tailwind's scanning): blue and red are here, green is not.
// A template literal with ${…} written directly in class is a compile error: tokens can only be assembled through variables, and unknown ones still warn once at run time.
const TONES = ["bg-blue-500", "bg-red-500"];
function toneClass(t: string): string {
    return "bg-" + t + "-500";
}
const active = signal(false);
const size = signal("sm");
const tone = signal("blue");
const busy = signal(false);
const state = signal("closed");
const clicks = signal(0);
const extra = "rounded-lg shadow-sm";
let a = 0;
let b = 0;
let c = 0;
let btn = 0;
let panel = 0;
let resp = 0;
let ring = 0;
function Badge(props: {
    class?: ClassValue;
}) {
    return <View ref={(n) => (c = nativeNode(n))} class={["px-2 border", props.class]}/>;
}
function App() {
    return (<View class="flex flex-col gap-2 p-2">
      <View ref={(n) => (a = nativeNode(n))} class={["p-2 bg-white", active.value && "bg-blue-500/50 text-white", extra]}/>
      <View ref={(n) => (b = nativeNode(n))} class={["h-4", size.value === "lg" ? "w-32" : "w-8", toneClass(tone.value), tone.value === "red" && "bg-red-500"]}/>
      <Badge class="border-red-500 rounded"/>
      <Button use={[a11y({ get busy() { return busy.value; } })]} ref={(n) => (btn = nativeNode(n))} disabled={busy.value} onClick={() => (clicks.value = clicks.value + 1)} class="p-1 bg-slate-200 active:bg-slate-400 disabled:opacity-50 hover:bg-slate-300 aria-busy:bg-yellow-200">
        go
      </Button>
      <View use={[a11y({ role: "region" })]} ref={(n) => (panel = nativeNode(n))} data-state={state.value} class="h-2 data-[state=open]:h-8 data-[state=closed]:bg-gray-100"/>
      <View ref={(n) => (resp = nativeNode(n))} class="w-4 sm:w-8 md:w-16 max-md:bg-red-100 dark:bg-black dark:md:bg-white"/>
      <View ref={(n) => (ring = nativeNode(n))} class="w-6 h-6 rounded-md ring-2 ring-offset-2 ring-indigo-500 focus-visible:ring-4 ring-offset-slate-50"/>
    </View>);
}
function check(name: string, ok: boolean): void {
    console.log((ok ? "ok " : "FAIL ") + name);
}
function hex(n: number): string {
    return "#" + (n + 4294967296).toString(16).slice(1);
}
function fields(n: number, ks: number[]): string {
    return ks.map((k) => String(styleField(n, k))).join(" ");
}
function center(n: number): [
    number,
    number
] {
    let x = 0;
    let y = 0;
    for (let m = n; m !== 0; m = parentOf(m)) {
        x += nodeX(m);
        y += nodeY(m);
    }
    return [x + 4, y + 4];
}
console.log("tones " + TONES.length);
traceNodeCalls(true);
const app = renderNativeTest(App, { width: 320, height: 240, checksum: true });
// print the framebuffer checksum after each frame (Node uses the same compositor thread, so pixels are part of the comparison and of .expected)
function sum(): void {
    console.log("checksum " + app.checksum());
}
app.traceTransactions(true);
app.frame();
sum();
console.log("a bg " + hex(styleField(a, 20)) + " color " + hex(styleField(a, 21)) + " radius " + styleField(a, 24) + " shadow " + styleField(a, 25));
console.log("b w " + styleField(b, 6) + " bg " + hex(styleField(b, 20)));
console.log("c border " + hex(styleField(c, 22)) + " w " + styleField(c, 23) + " radius " + styleField(c, 24));
// state changed: the array-joined result changed and so did the variable token (bg-red-500 is in a literal, so the assembled bg-red-500 is recognized)
(active.value = true);
(tone.value = "red");
(size.value = "lg");
app.frame();
sum();
console.log("a bg " + hex(styleField(a, 20)) + " color " + hex(styleField(a, 21)));
console.log("b w " + styleField(b, 6) + " bg " + hex(styleField(b, 20)));
check("a: bg-blue-500/50", styleField(a, 20) === 0x3b82f680);
// a class not in the table (bg-green-500 is in no literal): warns once and is ignored; the same string hits the cache the second time without warning
(tone.value = "green");
app.frame();
sum();
(tone.value = "red");
app.frame();
sum();
(tone.value = "green");
app.frame();
sum();
console.log("b bg " + hex(styleField(b, 20)));
// active: (press to release), click
const [bx, by] = center(btn);
app.pointerDown(bx, by);
console.log("btn state " + nodeState(btn) + " bg " + hex(styleField(btn, 20)));
app.pointerUp();
console.log("btn state " + nodeState(btn) + " bg " + hex(styleField(btn, 20)));
// disabled: the disabled: style, not clickable; the aria-busy variant
(busy.value = true);
app.frame();
sum();
console.log("btn disabled " + getAttribute(btn, "disabled") + " aria-busy " + getAttribute(btn, "aria-busy") + " opacity " + styleField(btn, 26) + " bg " + hex(styleField(btn, 20)));
const before = clicks.value;
app.click(bx, by);
app.frame();
sum();
check("disabled button gets no click", clicks.value === before);
(busy.value = false);
app.frame();
sum();
app.click(bx, by);
check("enabled button gets the click", clicks.value === before + 1);
(busy.value = true);
app.frame();
sum();
(busy.value = false);
app.frame();
sum();
console.log("btn disabled " + getAttribute(btn, "disabled") + " aria-busy " + getAttribute(btn, "aria-busy") + " opacity " + styleField(btn, 26));
// data-state
console.log("panel h " + styleField(panel, 8) + " bg " + hex(styleField(panel, 20)) + " role " + getAttribute(panel, "role"));
(state.value = "open");
app.frame();
sum();
console.log("panel h " + styleField(panel, 8) + " bg " + hex(styleField(panel, 20)));
// breakpoints: viewport 320 (no sm) → 700 (sm) → 800 (md); dark
console.log("resp " + fields(resp, [6, 20]));
app.setViewport(700, 240);
app.frame();
sum();
console.log("resp " + fields(resp, [6, 20]));
app.setViewport(800, 240);
app.frame();
sum();
console.log("resp " + fields(resp, [6, 20]));
setDarkMode(true);
app.frame();
sum();
console.log("resp dark md " + fields(resp, [6, 20]));
app.setViewport(320, 240);
app.frame();
sum();
console.log("resp dark " + fields(resp, [6, 20]));
setDarkMode(false);
app.frame();
sum();
console.log("resp " + fields(resp, [6, 20]));
// ring and focus-visible: (focus is driven by focus management; here the state is set directly)
console.log("ring " + styleField(ring, 64) + " " + hex(styleField(ring, 65)) + " offset " + styleField(ring, 66) + " " + hex(styleField(ring, 67)));
setNodeState(ring, NodeState.FocusVisible, true);
app.frame();
sum();
console.log("ring focus " + styleField(ring, 64));
const paint = app.lastTransaction().filter((r: TxRecord) => r.op === "paint" && r.id === app.groupOf(ring));
check("ring paint", paint.length === 1 && paint[0]!.v[10] === 4);
setNodeState(ring, NodeState.FocusVisible, false);
app.frame();
sum();
app.stop();
