import { View, Icon, Text } from "@lapisui/core";
import { signal } from "@lapisui/core/signals";
import { nativeNode } from "@lapisui/core/native";
import { renderNativeTest, firstChildOf, setDarkMode, nodeX, nodeY, nodeW, nodeH, parentOf, type TxRecord } from "@lapisui/core/native-test";
const mode = signal(0);
const ringed = signal(false);
let button = 0;
let label = 0;
let badge = 0;
function App() {
    return (<View class="flex flex-col gap-2 p-3 w-full h-full bg-white dark:bg-slate-900 transition-colors duration-300 ease-out">
      <View ref={(n) => (button = nativeNode(n))} class="px-3 h-8 rounded-md bg-blue-500 text-white hover:bg-blue-600 hover:text-yellow-200 transition">
        <Icon name="heart" class="size-4"/>
        Save
      </View>
      <View class="text-slate-700 dark:text-slate-200">
        <View class="transition-colors duration-500">
          <Text ref={(n) => (label = nativeNode(n))}>nested label</Text>
        </View>
      </View>
      <View ref={(n) => (badge = nativeNode(n))} class={["size-6 rounded-full bg-green-500 shadow-sm transition-all duration-200", mode.value === 1 && "animate-spin", mode.value === 2 && "animate-pulse", ringed.value && "ring-2 ring-offset-2 shadow-md"]}/>
      <View class="size-4 bg-red-500 animate-bounce"/>
    </View>);
}
const app = renderNativeTest(App, { width: 240, height: 200, checksum: true });
// print the framebuffer checksum after each frame (Node uses the same compositor thread, so pixels are part of the comparison and of .expected)
function sum(): void {
    console.log("checksum " + app.checksum());
}
app.traceTransactions(true);
function check(name: string, ok: boolean): void {
    console.log((ok ? "ok " : "FAIL ") + name);
}
function recs(op: string, node: number): TxRecord[] {
    const g = app.groupOf(node);
    return app.lastTransaction().filter((r) => r.op === op && r.id === g);
}
function absX(n: number): number {
    let x = 0;
    for (let a = n; a !== 0; a = parentOf(a))
        x += nodeX(a);
    return x;
}
function absY(n: number): number {
    let y = 0;
    for (let a = n; a !== 0; a = parentOf(a))
        y += nodeY(a);
    return y;
}
console.log("-- mount");
app.frame();
sum();
check("first paint has no transition", app.lastTransaction().filter((r) => r.op === "paint").every((r) => r.v[13]! === 0));
check("bounce loop on mount", app.lastTransaction().some((r) => r.op === "loop" && r.v[0]! === 1 && r.v[1]! === 1));
console.log("-- hover (colors + text)");
app.move(absX(button) + 4, absY(button) + 4);
app.frame();
sum();
const p = recs("paint", button);
check("button paint: colors and shadow bits, 150 ms ease-in-out", p.length === 1 && p[0]!.v[13]! === 5 && p[0]!.v[14]! === 1 && p[0]!.v[15]! === 150);
check("icon tint follows the button's transition", app.lastTransaction().some((r) => r.op === "glyphs" && r.v[2]! === 2 && r.v[r.v.length - 5]! === 150));
app.advance(160);
sum();
console.log("-- dark (inherited text color through a nested transition)");
setDarkMode(true);
app.frame();
sum();
const g = recs("glyphs", firstChildOf(label));
check("label glyphs take the nearest colors transition (500 ms)", g.length === 1 && g[0]!.v[g[0]!.v.length - 5]! === 500);
app.advance(320);
sum();
console.log("-- animate-spin, then pulse, then none");
(mode.value = 1);
app.frame();
sum();
check("spin: one rotate track", recs("loop", badge).length === 1 && recs("loop", badge)[0]!.v[0]! === 9);
(mode.value = 2);
app.frame();
sum();
const l = recs("loop", badge);
check("pulse: stop, then an opacity track", l.length === 2 && l[0]!.v[3]! === 0 && l[1]!.v[0]! === 4);
(mode.value = 0);
app.frame();
sum();
// prop = Prop.Count: removes all tracks
check("none: stop only", recs("loop", badge).length === 1 && recs("loop", badge)[0]!.v[0]! === 13);
console.log("-- ring and shadow (transition-all covers shadow)");
(ringed.value = true);
app.frame();
sum();
const q = recs("paint", badge);
check("ring paint animates shadow", q.length === 1 && (q[0]!.v[13]! & 4) !== 0 && q[0]!.v[10]! === 2);
app.advance(240);
sum();
