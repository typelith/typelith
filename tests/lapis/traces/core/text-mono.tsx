import { View, Text } from "@lapisui/core";
import { signal } from "@lapisui/core/signals";
import { nativeNode } from "@lapisui/core/native";
import { renderNativeTest, nodeW, firstChildOf, type TxRecord } from "@lapisui/core/native-test";
// font-mono / font-sans agree on the three targets. The fontFamily field inherits as in CSS and is part of the font key and face key; the embedded monospace font lith-mono
// (ASCII of Liberation Mono 2.x, each glyph 1229/2048 em) is linked on demand: only programs using font-mono register its outlines in the style module;
// the macOS platform font uses the system monospace font.
const flip = signal(false);
let sans = 0;
let mono = 0;
let narrow = 0;
let wide = 0;
let inherited = 0;
let back = 0;
let styled = 0;
let tracked = 0;
let cut = 0;
let toggled = 0;
function App() {
    return (<View class="flex flex-col items-start gap-1 p-2 w-full h-full bg-white">
      <Text ref={(n) => (sans = nativeNode(n))}>il1 WMw</Text>
      <Text ref={(n) => (mono = nativeNode(n))} class="font-mono">il1 WMw</Text>
      <Text ref={(n) => (narrow = nativeNode(n))} class="font-mono">iiii</Text>
      <Text ref={(n) => (wide = nativeNode(n))} class="font-mono">MMMM</Text>
      <View class="font-mono">
        <Text ref={(n) => (inherited = nativeNode(n))}>il1 WMw</Text>
        {/* children of a block container stretch to its width: compare glyph positions, not box widths */}
        <Text ref={(n) => (back = nativeNode(n))} class="font-sans">il1 WMw</Text>
      </View>
      <Text ref={(n) => (styled = nativeNode(n))} class="font-mono font-bold italic underline">il1 WMw</Text>
      <Text ref={(n) => (tracked = nativeNode(n))} class="font-mono tracking-widest">iiii</Text>
      <View class="w-20">
        <Text ref={(n) => (cut = nativeNode(n))} class="font-mono truncate">0123456789abcdef</Text>
      </View>
      <Text ref={(n) => (toggled = nativeNode(n))} class={flip.value ? "font-mono" : "font-sans"}>il1 WMw</Text>
    </View>);
}
const app = renderNativeTest(App, { width: 240, height: 320, checksum: true });
function check(name: string, ok: boolean): void {
    console.log((ok ? "ok " : "FAIL ") + name);
}
let records: TxRecord[] = [];
function glyphs(node: number): TxRecord | undefined {
    const g = app.groupOf(firstChildOf(node));
    for (const r of records) if (r.op === "glyphs" && r.id === g) return r;
    return undefined;
}
function xs(node: number): number[] {
    const r = glyphs(node);
    const out: number[] = [];
    if (r) for (let k = 0; k < r.v[3]!; k++) if (r.v[4 + k * 3]! !== 0xffffffff) out.push(r.v[4 + k * 3 + 1]!);
    return out;
}
function face(node: number): number {
    return (glyphs(node)?.v[2] ?? -1) & 0xff;
}
function w(node: number): number {
    return nodeW(firstChildOf(node));
}
// each character of 16px lith-mono is 16 × 1229 / 2048 wide
const ADVANCE = 16 * 1229 / 2048;
function evenly(x: number[], step: number): boolean {
    for (let k = 1; k < x.length; k++) if (Math.abs(x[k]! - x[k - 1]! - step) > 0.01) return false;
    return x.length > 1;
}
app.traceTransactions(true);
console.log("-- mount");
app.frame();
records = app.lastTransaction();
const before = app.checksum();
console.log("checksum " + before);
for (const [name, node] of [["sans", sans], ["mono", mono], ["narrow", narrow], ["wide", wide], ["inherited", inherited], ["back", back],
    ["styled", styled], ["tracked", tracked], ["cut", cut], ["toggled", toggled]] as [string, number][])
    console.log(name + " w " + w(node) + " face " + face(node) + " x " + JSON.stringify(xs(node)));
check("font-mono: every glyph advances 1229/2048 em", evenly(xs(mono), ADVANCE) && Math.abs(w(mono) - 7 * ADVANCE) < 0.01);
check("font-mono: narrow and wide letters measure the same", w(narrow) === w(wide) && w(narrow) !== w(mono));
check("font-sans is proportional", !evenly(xs(sans), ADVANCE) && w(sans) !== w(mono));
check("glyph records name the face: 0 sans, 3 mono", face(sans) === 0 && face(mono) === 3);
check("fontFamily inherits; font-sans in a mono subtree switches back", w(inherited) === w(mono) && face(inherited) === 3 && JSON.stringify(xs(back)) === JSON.stringify(xs(sans)) && face(back) === 0);
check("bold mono is face 4 and keeps the cell width; italic and underline combine", face(styled) === 4 && (glyphs(styled)!.v[2]! & 0x300) === 0x300 &&
    xs(styled)[1]! - xs(styled)[0]! > ADVANCE && evenly(xs(styled), xs(styled)[1]! - xs(styled)[0]!));
check("tracking adds to the mono advance", evenly(xs(tracked), ADVANCE + 1.6));
check("truncate cuts mono text at the cell grid", w(cut) <= 80 && xs(cut).length > 1 && evenly(xs(cut), ADVANCE));
console.log("-- font-mono at runtime");
flip.value = true;
app.frame();
records = app.lastTransaction();
console.log("toggled w " + w(toggled) + " face " + face(toggled));
check("runtime class change remeasures with lith-mono", w(toggled) === w(mono) && face(toggled) === 3);
check("pixels change", app.checksum() !== before);
app.stop();
console.log("done");
