import { View, Text } from "@lapisui/core";
import { signal } from "@lapisui/core/signals";
import { nativeNode } from "@lapisui/core/native";
import { renderNativeTest, nodeX, nodeW, firstChildOf, type TxRecord } from "@lapisui/core/native-test";
// text-left | center | right agree on the three targets. Each line's x offset = max(0, line box width - line width) × {0, ½, 1};
// inheritance (written on an ancestor), multi-line wrapping, lines that do not fit (aligned to the start edge), switching class at run time.
const flip = signal(false);
let left = 0;
let center = 0;
let right = 0;
let wrapped = 0;
let narrow = 0;
let toggled = 0;
let start = 0;
let end = 0;
function App() {
    return (<View class="flex flex-col gap-1 p-2 w-full h-full bg-white">
      <Text ref={(n) => (left = nativeNode(n))} class="text-left">abc</Text>
      <Text ref={(n) => (center = nativeNode(n))} class="text-center">abc</Text>
      <Text ref={(n) => (right = nativeNode(n))} class="text-right">abc</Text>
      <View class="w-24 text-center">
        <Text ref={(n) => (wrapped = nativeNode(n))}>one two three four five</Text>
      </View>
      <View class="w-8 text-right">
        <Text ref={(n) => (narrow = nativeNode(n))}>overflowing</Text>
      </View>
      <Text ref={(n) => (toggled = nativeNode(n))} class={flip.value ? "text-right" : "text-left"}>xy</Text>
      <Text ref={(n) => (start = nativeNode(n))} class="text-start">s</Text>
      <Text ref={(n) => (end = nativeNode(n))} class="text-end">e</Text>
    </View>);
}
const app = renderNativeTest(App, { width: 200, height: 260, checksum: true });
function check(name: string, ok: boolean): void {
    console.log((ok ? "ok " : "FAIL ") + name);
}
function glyphs(node: number): TxRecord | undefined {
    const g = app.groupOf(firstChildOf(node));
    for (const r of app.lastTransaction()) if (r.op === "glyphs" && r.id === g) return r;
    return undefined;
}
// x of the first and last glyph of each line (grouped by y)
function lines(node: number): string {
    const r = glyphs(node);
    if (r === undefined) return "none";
    const v = r.v;
    const n = v[3]!;
    let out = "";
    let y = -1;
    let first = 0;
    let last = 0;
    for (let k = 0; k < n; k++) {
        const x = v[4 + k * 3 + 1]!;
        const gy = v[4 + k * 3 + 2]!;
        if (gy !== y) {
            if (k > 0) out += " [" + y + ": " + first + ".." + last + "]";
            y = gy;
            first = x;
        }
        last = x;
    }
    if (n > 0) out += " [" + y + ": " + first + ".." + last + "]";
    return "w " + nodeW(firstChildOf(node)) + out;
}
function firstX(node: number): number {
    const r = glyphs(node);
    return r === undefined ? -1 : r.v[5]!;
}
app.traceTransactions(true);
console.log("-- mount");
app.frame();
console.log("checksum " + app.checksum());
for (const [name, node] of [["left", left], ["center", center], ["right", right], ["wrapped", wrapped], ["narrow", narrow], ["toggled", toggled], ["start", start], ["end", end]] as [string, number][])
    console.log(name + " x " + nodeX(node) + " " + lines(node));
const w = nodeW(firstChildOf(left));
check("left starts at 0", firstX(left) === 0);
check("center is inside the line box", firstX(center) > 0 && firstX(center) < w);
check("right is right of center", firstX(right) > firstX(center));
check("center and right are symmetric", Math.abs((firstX(right) - firstX(center)) - firstX(center)) < 1e-3);
check("overflowing line keeps the start edge", firstX(narrow) === 0);
check("text-start = left, text-end = right", firstX(start) === 0 && firstX(end) > 0);
console.log("-- flip");
flip.value = true;
app.frame();
console.log("checksum " + app.checksum());
console.log("toggled " + lines(toggled));
check("toggled moved right", firstX(toggled) > 0);
app.stop();
console.log("done");
