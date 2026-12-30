import { View, Text, TextArea } from "@lapisui/core";
import { nativeNode } from "@lapisui/core/native";
import { renderNativeTest, nodeW, nodeH, firstChildOf, type TxRecord } from "@lapisui/core/native-test";
// white-space: normal / nowrap collapse white space (CSS Text 3 processing): consecutive spaces merge into one, newlines and tabs count as spaces.
// pre / pre-wrap keep it; textarea text is treated as pre-wrap (the browser default), user input is not collapsed.
let normal = 0;
let nowrap = 0;
let wrapped = 0;
let pre = 0;
let tab = 0;
let area = 0;
function App() {
    return (<View class="flex flex-col gap-1 p-2 w-full h-full bg-white">
      <View class="w-40"><Text ref={(n) => (normal = nativeNode(n))}>{"a    b\nc"}</Text></View>
      <View class="w-40"><Text ref={(n) => (nowrap = nativeNode(n))} class="whitespace-nowrap">{"a    b\nc"}</Text></View>
      <View class="w-16"><Text ref={(n) => (wrapped = nativeNode(n))}>{"one\ntwo   three\r\nfour"}</Text></View>
      <View class="w-40"><Text ref={(n) => (pre = nativeNode(n))} class="whitespace-pre">{"a    b\nc"}</Text></View>
      <View class="w-40"><Text ref={(n) => (tab = nativeNode(n))}>{"a\t\tb"}</Text></View>
      <TextArea ref={(n) => (area = nativeNode(n))} class="w-40 h-16" value={"x    y\nz"}/>
    </View>);
}
const app = renderNativeTest(App, { width: 240, height: 320, checksum: true });
function check(name: string, ok: boolean): void {
    console.log((ok ? "ok " : "FAIL ") + name);
}
function glyphs(node: number): TxRecord | undefined {
    const g = app.groupOf(firstChildOf(node));
    for (const r of app.lastTransaction()) if (r.op === "glyphs" && r.id === g) return r;
    return undefined;
}
function lines(node: number): string[] {
    const r = glyphs(node);
    const out: string[] = [];
    if (r === undefined) return out;
    let y = -1;
    for (let k = 0; k < r.v[3]!; k++) {
        const glyph = r.v[4 + k * 3]!;
        const gy = r.v[4 + k * 3 + 2]!;
        if (gy !== y) { out.push(""); y = gy; }
        out[out.length - 1] += glyph < 95 ? String.fromCharCode(glyph + 32) : "?";
    }
    return out;
}
app.traceTransactions(true);
console.log("-- mount");
app.frame();
console.log("checksum " + app.checksum());
// the textarea's displayed text is in field → wrapper → text (the wrapper is the positioning container of caret / selection)
const areaWrapper = firstChildOf(area);
for (const [name, node] of [["normal", normal], ["nowrap", nowrap], ["wrapped", wrapped], ["pre", pre], ["tab", tab], ["textarea", areaWrapper]] as [string, number][])
    console.log(name + " box " + nodeW(firstChildOf(node)) + "x" + nodeH(firstChildOf(node)) + " " + JSON.stringify(lines(node)));
check("normal: one line, spaces collapsed", JSON.stringify(lines(normal)) === JSON.stringify(["a b c"]));
check("nowrap: one line, spaces collapsed", JSON.stringify(lines(nowrap)) === JSON.stringify(["a b c"]));
check("normal: newlines are spaces when wrapping", JSON.stringify(lines(wrapped)) === JSON.stringify(["one two", "three", "four"]));
check("pre keeps spaces and newlines", JSON.stringify(lines(pre)) === JSON.stringify(["a    b", "c"]));
check("tabs collapse with spaces", JSON.stringify(lines(tab)) === JSON.stringify(["a b"]));
check("a text area keeps what was typed", JSON.stringify(lines(areaWrapper)) === JSON.stringify(["x    y", "z"]));
check("same width as the collapsed text", nodeW(firstChildOf(normal)) === nodeW(firstChildOf(nowrap)));
app.stop();
console.log("done");
