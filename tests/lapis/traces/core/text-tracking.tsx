import { View, Text } from "@lapisui/core";
import { signal } from "@lapisui/core/signals";
import { nativeNode } from "@lapisui/core/native";
import { renderNativeTest, nodeW, nodeH, firstChildOf, type TxRecord } from "@lapisui/core/native-test";
// tracking-* agrees on the three targets. letter-spacing is added after each code point (as in CSS; a surrogate pair is one code point),
// consistent across measurement, wrapping and glyph positions; inherited with the font key (written on an ancestor), children may override; combined with text-center and truncate; class switched at run time.
const flip = signal(false);
let plain = 0;
let normal = 0;
let tight = 0;
let widest = 0;
let inherited = 0;
let overridden = 0;
let centered = 0;
let wrapNormal = 0;
let wrapWidest = 0;
let truncated = 0;
let pairPlain = 0;
let pairWidest = 0;
let toggled = 0;
function App() {
    return (<View class="flex flex-col items-start gap-1 p-2 w-full h-full bg-white">
      <Text ref={(n) => (plain = nativeNode(n))}>abcde</Text>
      <Text ref={(n) => (normal = nativeNode(n))} class="tracking-normal">abcde</Text>
      <Text ref={(n) => (tight = nativeNode(n))} class="tracking-tight">abcde</Text>
      <Text ref={(n) => (widest = nativeNode(n))} class="tracking-widest">abcde</Text>
      <View class="tracking-widest">
        <Text ref={(n) => (inherited = nativeNode(n))}>abcde</Text>
        <Text ref={(n) => (overridden = nativeNode(n))} class="tracking-normal">abcde</Text>
      </View>
      <View class="w-40 text-center tracking-wider">
        <Text ref={(n) => (centered = nativeNode(n))}>abc</Text>
      </View>
      <View class="w-[90px]">
        <Text ref={(n) => (wrapNormal = nativeNode(n))}>aaaa bbbb</Text>
      </View>
      <View class="w-[90px] tracking-widest">
        <Text ref={(n) => (wrapWidest = nativeNode(n))}>aaaa bbbb</Text>
      </View>
      <View class="w-16">
        <Text ref={(n) => (truncated = nativeNode(n))} class="truncate tracking-widest">abcdefghijkl</Text>
      </View>
      <Text ref={(n) => (pairPlain = nativeNode(n))}>{"a\u{1F600}b"}</Text>
      <Text ref={(n) => (pairWidest = nativeNode(n))} class="tracking-widest">{"a\u{1F600}b"}</Text>
      <Text ref={(n) => (toggled = nativeNode(n))} class={flip.value ? "tracking-widest" : "tracking-normal"}>abcde</Text>
    </View>);
}
const app = renderNativeTest(App, { width: 240, height: 420, checksum: true });
function check(name: string, ok: boolean): void {
    console.log((ok ? "ok " : "FAIL ") + name);
}
function near(a: number, b: number): boolean {
    return Math.abs(a - b) < 0.01;
}
let records: TxRecord[] = [];
function glyphs(node: number): TxRecord | undefined {
    const g = app.groupOf(firstChildOf(node));
    for (const r of records) if (r.op === "glyphs" && r.id === g) return r;
    return undefined;
}
// glyph x (all lines in turn)
function xs(node: number): number[] {
    const r = glyphs(node);
    const out: number[] = [];
    if (r === undefined) return out;
    for (let k = 0; k < r.v[3]!; k++) out.push(r.v[4 + k * 3 + 1]!);
    return out;
}
function lineCount(node: number): number {
    const r = glyphs(node);
    if (r === undefined) return 0;
    let n = 0;
    let y = -1;
    for (let k = 0; k < r.v[3]!; k++) {
        const gy = r.v[4 + k * 3 + 2]!;
        if (gy !== y) { n++; y = gy; }
    }
    return n;
}
function w(node: number): number {
    return nodeW(firstChildOf(node));
}
function show(name: string, node: number): void {
    console.log(name + " box " + w(node) + "x" + nodeH(firstChildOf(node)) + " lines " + lineCount(node) + " x " + JSON.stringify(xs(node)));
}
app.traceTransactions(true);
console.log("-- mount");
app.frame();
records = app.lastTransaction();
console.log("checksum " + app.checksum());
for (const [name, node] of [["plain", plain], ["normal", normal], ["tight", tight], ["widest", widest], ["inherited", inherited], ["overridden", overridden],
    ["centered", centered], ["wrapNormal", wrapNormal], ["wrapWidest", wrapWidest], ["truncated", truncated], ["pairPlain", pairPlain], ["pairWidest", pairWidest],
    ["toggled", toggled]] as [string, number][])
    show(name, node);
const fs = 16;
check("tracking-normal is the default", near(w(normal), w(plain)) && JSON.stringify(xs(normal)) === JSON.stringify(xs(plain)));
check("widest adds 0.1em after each of the 5 code points", near(w(widest) - w(plain), 5 * 0.1 * fs));
check("tight takes 0.025em after each code point", near(w(plain) - w(tight), 5 * 0.025 * fs));
check("glyph k moves by k × 0.1em", xs(widest).length === 5 && xs(widest).every((x, k) => near(x - xs(plain)[k]!, k * 0.1 * fs)));
check("inherited from an ancestor", near(w(inherited), w(widest)) && JSON.stringify(xs(inherited)) === JSON.stringify(xs(widest)));
check("a child overrides the inherited value", JSON.stringify(xs(overridden)) === JSON.stringify(xs(plain)));
// glyph width of "abc" = x of d in plain; centering offset = (160 - (glyph width + 3 × 0.05em)) / 2
check("text-center uses the spaced width", near(xs(centered)[0]!, (160 - (xs(plain)[3]! + 3 * 0.05 * fs)) / 2));
check("tracking can push a word to the next line", lineCount(wrapNormal) === 1 && lineCount(wrapWidest) === 2);
check("a surrogate pair is one code point", near(w(pairWidest) - w(pairPlain), 3 * 0.1 * fs));
const t = xs(truncated);
check("truncate keeps the dots inside the box", t.length >= 4 && t[t.length - 1]! < 64);
console.log("-- tracking-widest at runtime");
flip.value = true;
app.frame();
records = app.lastTransaction();
show("toggled", toggled);
check("runtime class change re-measures", near(w(toggled), w(widest)));
app.stop();
console.log("done");
