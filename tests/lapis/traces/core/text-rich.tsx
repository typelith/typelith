import { View, Text } from "@lapisui/core";
import { signal } from "@lapisui/core/signals";
import { nativeNode } from "@lapisui/core/native";
import { renderNativeTest, firstChildOf, nextSiblingOf, screenX, screenY, nodeW, type TxRecord } from "@lapisui/core/native-test";
// Nested <Text> is an inline span. Each text node draws only its own pieces (glyph records in paragraph local coordinates,
// without decoration bits); span backgrounds and the decoration lines of declaring elements are SetInlinePaint (inline lines in the trace), mixed font sizes follow CSS 2.1 line boxes;
// vertical-align, line breaks (there is no `<Break/>`: write `{"\n"}` with `whitespace-pre-line`), the line-clamp ellipsis uses the paragraph owner's font; an event bubbles from the span the click landed on.
const red = signal(true);
let mixed = 0;
let deco = 0;
let chem = 0;
let mark = 0;
let lines = 0;
let clamp = 0;
let spanNode = 0;
let markSpan = 0;
const log: string[] = [];
function App() {
    return (<View class="flex flex-col items-start gap-2 p-2 w-full h-full bg-white">
      <Text ref={(n) => (mixed = nativeNode(n))} class="w-[200px]" onClick={() => log.push("mixed")}>Plain <Text ref={(n) => (spanNode = nativeNode(n))} class={red.value ? "font-bold text-red-600" : "font-bold text-blue-600"} onClick={() => log.push("bold")}>bold red</Text> and <Text class="italic">italic</Text> plus <Text class="font-mono bg-gray-100 px-1 rounded">code()</Text> then <Text class="text-2xl">BIG</Text> words that wrap.</Text>
      <Text ref={(n) => (deco = nativeNode(n))} class="line-through">see <Text class="underline decoration-dashed decoration-red-500 decoration-2 underline-offset-4">dashed <Text class="text-blue-600 no-underline">blue</Text></Text> done</Text>
      <Text ref={(n) => (chem = nativeNode(n))}>H<Text class="align-sub text-xs">2</Text>O and x<Text class="align-super text-xs">2</Text> and <Text class="align-middle text-xs">mid</Text></Text>
      <Text ref={(n) => (mark = nativeNode(n))} class="w-24">find <Text ref={(n) => (markSpan = nativeNode(n))} class="bg-yellow-200 rounded-sm px-0.5" onClick={() => log.push("mark")}>the keyword across lines</Text> here</Text>
      <Text ref={(n) => (lines = nativeNode(n))} class="whitespace-pre-line">line one{"\n"}line two</Text>
      <Text ref={(n) => (clamp = nativeNode(n))} class="line-clamp-1 w-24">aaa <Text class="font-bold">bbb ccc ddd eee</Text></Text>
    </View>);
}
const app = renderNativeTest(App, { width: 240, height: 360, checksum: true });
function check(name: string, ok: boolean): void {
    console.log((ok ? "ok " : "FAIL ") + name);
}
function records(op: string): TxRecord[] {
    const out: TxRecord[] = [];
    for (const r of app.lastTransaction()) if (r.op === op) out.push(r);
    return out;
}
function glyphsOf(text: number): TxRecord | undefined {
    const g = app.groupOf(text);
    for (const r of app.lastTransaction()) if (r.op === "glyphs" && r.id === g) return r;
    return undefined;
}
function inlineOf(node: number): TxRecord | undefined {
    const g = app.groupOf(node);
    for (const r of app.lastTransaction()) if (r.op === "inline" && r.id === g) return r;
    return undefined;
}
// a glyph's window position: [x, baseline y] of glyph k of a text node's record
function glyphAt(text: number, k: number): [number, number] {
    const r = glyphsOf(text)!;
    return [screenX(text) + r.v[4 + k * 3 + 1]!, screenY(text) + r.v[4 + k * 3 + 2]!];
}
app.traceTransactions(true);
console.log("-- mount");
app.frame();
console.log("checksum " + app.checksum());
const spanText = firstChildOf(spanNode);
const plainText = firstChildOf(mixed);
// one paragraph: the text node after the span starts where the span's text ends on the same line
const bold = glyphsOf(spanText)!;
check("the bold span is bold and red, without decoration bits", (bold.v[2]! & 0xff) === 1 && bold.v[0] === 0xdc2626ff && (bold.v[2]! & 0xe00) === 0);
check("text nodes and spans share the paragraph's content box", nodeW(spanText) === nodeW(plainText) && nodeW(spanNode) === nodeW(plainText));
const big = records("glyphs").filter((r) => r.v[1] === 24);
check("the text-2xl span is 24 px", big.length === 1);
function sameBaseline(y: number): boolean {
    for (const r of records("glyphs")) {
        if (r.v[1] !== 16) continue;
        for (let k = 0; k < r.v[3]!; k++) if (r.v[4 + k * 3 + 2] === y) return true;
    }
    return false;
}
check("mixed sizes share a baseline", big.length === 1 && sameBaseline(big[0]!.v[6]!));
const dashed = inlineOf(nextSiblingOf(firstChildOf(deco)))!;
check("the dashed underline is drawn once by its declaring span", dashed !== undefined && dashed.v[0] === 1 && dashed.v[2] === 0xef4444ff && dashed.v[7] === 3);
const through = inlineOf(deco)!;
check("the owner's line-through spans the line", through !== undefined && through.v[0] === 1 && through.v[1] === 2);
const sub = glyphsOf(firstChildOf(nextSiblingOf(firstChildOf(chem))))!;
const sup = glyphsOf(firstChildOf(nextSiblingOf(nextSiblingOf(nextSiblingOf(firstChildOf(chem))))))!;
const h = glyphsOf(firstChildOf(chem))!;
check("align-sub lowers, align-super raises", sub.v[6]! > h.v[6]! && sup.v[6]! < h.v[6]!);
const marks = inlineOf(markSpan)!;
check("the highlight wraps: one background per line, rounded only at the outer ends", marks.v[0]! >= 2 && marks.v[7]! > 0 && marks.v[8] === 0 && marks.v[1 + (marks.v[0]! - 1) * 10 + 6] === 0 && marks.v[1 + (marks.v[0]! - 1) * 10 + 7]! > 0);
const two = glyphsOf(firstChildOf(lines))!;
check("<Break/> starts a line", glyphsOf(nextSiblingOf(nextSiblingOf(firstChildOf(lines))))!.v[6]! > two.v[6]!);
const ell = glyphsOf(clamp);
check("line-clamp: the owner draws the ellipsis in its own (regular) font", ell !== undefined && ell.v[3] === 3 && (ell.v[2]! & 0xff) === 0);
console.log("-- click the bold span, the highlight's second line, and the owner");
const [bx, by] = glyphAt(spanText, 1);
app.click(bx + 1, by - 3);
const markText = firstChildOf(markSpan);
const mr = glyphsOf(markText)!;
const n = mr.v[3]!;
const [mx, my] = glyphAt(markText, n - 1);
app.click(mx + 1, my - 3);
const [px, py] = glyphAt(plainText, 0);
app.click(px + 1, py - 3);
console.log("events " + log.join(" "));
check("clicks hit the fragment under the point and bubble to the owner", log.join(" ") === "bold mixed mark mixed");
console.log("-- recolor the span");
red.value = false;
app.frame();
console.log("checksum " + app.checksum());
check("only the span's text is repainted", records("glyphs").length === 1 && glyphsOf(spanText)!.v[0] === 0x2563ebff);
app.stop();
console.log("done");
