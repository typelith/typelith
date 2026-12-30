import { View, Text } from "@lapisui/core";
import { signal } from "@lapisui/core/signals";
import { nativeNode } from "@lapisui/core/native";
import { renderNativeTest, nodeW, firstChildOf, type TxRecord } from "@lapisui/core/native-test";
// font-variant-numeric such as tabular-nums agrees on the three targets. The fontVariantNumeric field inherits as in CSS and is part of the font key and face key;
// the macOS platform font enables OpenType features by value (tnum / pnum / lnum / onum / zero). The embedded font lith-sans (Liberation Sans 2.x)
// lacks these features and its digits are already equal width (1139 units): as in a browser using this font, measurement and glyphs are unchanged.
const flip = signal(false);
let plain = 0;
let tabular = 0;
let ones = 0;
let zeros = 0;
let inherited = 0;
let proportional = 0;
let oldstyle = 0;
let slashed = 0;
let toggled = 0;
function App() {
    return (<View class="flex flex-col items-start gap-1 p-2 w-full h-full bg-white">
      <Text ref={(n) => (plain = nativeNode(n))}>1234567890</Text>
      <Text ref={(n) => (tabular = nativeNode(n))} class="tabular-nums">1234567890</Text>
      <Text ref={(n) => (ones = nativeNode(n))} class="tabular-nums">1111</Text>
      <Text ref={(n) => (zeros = nativeNode(n))} class="tabular-nums">0000</Text>
      <View class="tabular-nums">
        <Text ref={(n) => (inherited = nativeNode(n))}>1234567890</Text>
        <Text ref={(n) => (proportional = nativeNode(n))} class="proportional-nums">1234567890</Text>
      </View>
      <Text ref={(n) => (oldstyle = nativeNode(n))} class="oldstyle-nums">1234567890</Text>
      <Text ref={(n) => (slashed = nativeNode(n))} class="slashed-zero">1234567890</Text>
      <Text ref={(n) => (toggled = nativeNode(n))} class={flip.value ? "tabular-nums" : "normal-nums"}>1234567890</Text>
    </View>);
}
const app = renderNativeTest(App, { width: 240, height: 320, checksum: true });
function check(name: string, ok: boolean): void {
    console.log((ok ? "ok " : "FAIL ") + name);
}
let records: TxRecord[] = [];
function xs(node: number): string {
    const g = app.groupOf(firstChildOf(node));
    for (const r of records) if (r.op === "glyphs" && r.id === g) {
        const out: number[] = [];
        for (let k = 0; k < r.v[3]!; k++) out.push(r.v[4 + k * 3 + 1]!);
        return JSON.stringify(out);
    }
    return "none";
}
function w(node: number): number {
    return nodeW(firstChildOf(node));
}
app.traceTransactions(true);
console.log("-- mount");
app.frame();
records = app.lastTransaction();
const before = app.checksum();
console.log("checksum " + before);
for (const [name, node] of [["plain", plain], ["tabular", tabular], ["ones", ones], ["zeros", zeros], ["inherited", inherited], ["proportional", proportional],
    ["oldstyle", oldstyle], ["slashed", slashed], ["toggled", toggled]] as [string, number][])
    console.log(name + " w " + w(node) + " x " + xs(node));
check("tabular digits are equal width", w(ones) === w(zeros));
check("lith-sans has no numeric features: tabular-nums measures and places glyphs like normal", w(tabular) === w(plain) && xs(tabular) === xs(plain));
check("inherited and overridden values render like normal too", xs(inherited) === xs(plain) && xs(proportional) === xs(plain));
check("oldstyle-nums and slashed-zero render the default figures", xs(oldstyle) === xs(plain) && xs(slashed) === xs(plain));
console.log("-- tabular-nums at runtime");
flip.value = true;
app.frame();
records = app.lastTransaction();
console.log("toggled w " + w(toggled));
check("runtime class change keeps the layout", w(toggled) === w(plain));
check("pixels unchanged", app.checksum() === before);
app.stop();
console.log("done");
