import { View, Text } from "@lapisui/core";
import { signal } from "@lapisui/core/signals";
import { nativeNode } from "@lapisui/core/native";
import { renderNativeTest, nodeW, nodeH, firstChildOf, nextSiblingOf, type TxRecord } from "@lapisui/core/native-test";
// line-clamp-1…6 / line-clamp-[n] / line-clamp-none and lineClamp in style. Only the first n lines are laid out and drawn; when more text follows,
// the last line is cut as truncate does and gets an ellipsis ("..." shortened until it fits, surrogate pairs not split, no space before the ellipsis). Explicit newlines and CJK count as lines as usual.
// Each text node prints its lines: line number (by y), glyph count, x of the first and last glyph, ASCII glyphs turned back into characters.
const flip = signal(false);
let free = 0;
let two = 0;
let fits = 0;
let one = 0;
let lines3 = 0;
let cjk = 0;
let centered = 0;
let inherited = 0;
let reset = 0;
let styled = 0;
let toggled = 0;
let pieces = 0;
function App() {
    return (<View class="flex flex-col items-start gap-1 p-2 w-full h-full bg-white">
      <View class="w-20"><Text ref={(n) => (free = nativeNode(n))}>aaa bbb ccc ddd eee</Text></View>
      <View class="w-20"><Text ref={(n) => (two = nativeNode(n))} class="line-clamp-2">aaa bbb ccc ddd eee</Text></View>
      <View class="w-20"><Text ref={(n) => (fits = nativeNode(n))} class="line-clamp-2">aaa bbb ccc</Text></View>
      <View class="w-40"><Text ref={(n) => (one = nativeNode(n))} class="line-clamp-1">the quick brown fox jumps over</Text></View>
      <View class="w-40"><Text ref={(n) => (lines3 = nativeNode(n))} class="line-clamp-2 whitespace-pre-line">{"one\ntwo\nthree"}</Text></View>
      <View class="w-12"><Text ref={(n) => (cjk = nativeNode(n))} class="line-clamp-2">{"你好世界你好世界你好世界"}</Text></View>
      <View class="w-24 text-center"><Text ref={(n) => (centered = nativeNode(n))} class="line-clamp-1">aaa bbb ccc ddd</Text></View>
      <View class="w-20 line-clamp-1"><Text ref={(n) => (inherited = nativeNode(n))}>aaa bbb ccc ddd eee</Text></View>
      <View class="w-20 line-clamp-1"><Text ref={(n) => (reset = nativeNode(n))} class="line-clamp-none">aaa bbb ccc ddd eee</Text></View>
      <View class="w-20"><Text ref={(n) => (styled = nativeNode(n))} style={{ lineClamp: 1 }}>aaa bbb ccc ddd eee</Text></View>
      <View class="w-20"><Text ref={(n) => (pieces = nativeNode(n))} class="line-clamp-1">{"aaa "}{"bbb ccc"}{" ddd"}</Text></View>
      <View class="w-20"><Text ref={(n) => (toggled = nativeNode(n))} class={flip.value ? "line-clamp-none" : "line-clamp-2"}>aaa bbb ccc ddd eee</Text></View>
    </View>);
}
const app = renderNativeTest(App, { width: 240, height: 600, checksum: true });
function check(name: string, ok: boolean): void {
    console.log((ok ? "ok " : "FAIL ") + name);
}
let records: TxRecord[] = [];
function glyphs(node: number): TxRecord | undefined {
    const g = app.groupOf(firstChildOf(node));
    for (const r of records) if (r.op === "glyphs" && r.id === g) return r;
    return undefined;
}
// the text of each line (split by y)
function rows(node: number): string[] {
    const r = glyphs(node);
    if (r === undefined) return [];
    const v = r.v;
    const out: string[] = [];
    let y = -1;
    for (let k = 0; k < v[3]!; k++) {
        const glyph = v[4 + k * 3]!;
        const gy = v[4 + k * 3 + 2]!;
        if (gy !== y) { out.push(""); y = gy; }
        out[out.length - 1] += glyph < 95 ? String.fromCharCode(glyph + 32) : "?";
    }
    return out;
}
// the piece each node of an inline run draws
function pieceTexts(node: number): string[] {
    const out: string[] = [];
    for (let c = firstChildOf(node); c !== 0; c = nextSiblingOf(c)) {
        const g = app.groupOf(c);
        let s = "";
        for (const r of records) if (r.op === "glyphs" && r.id === g) for (let k = 0; k < r.v[3]!; k++) { const gl = r.v[4 + k * 3]!; s += gl < 95 ? String.fromCharCode(gl + 32) : "?"; }
        out.push(s);
    }
    return out;
}
function lastX(node: number): number {
    const r = glyphs(node)!;
    return r.v[4 + (r.v[3]! - 1) * 3 + 1]!;
}
function firstX(node: number): number {
    return glyphs(node)!.v[5]!;
}
function show(name: string, node: number): void {
    console.log(name + " box " + nodeW(node) + "x" + nodeH(node) + " " + JSON.stringify(rows(node)));
}
app.traceTransactions(true);
console.log("-- mount");
app.frame();
records = app.lastTransaction();
console.log("checksum " + app.checksum());
for (const [n, node] of [["free", free], ["two", two], ["fits", fits], ["one", one], ["lines3", lines3], ["cjk", cjk], ["centered", centered],
    ["inherited", inherited], ["reset", reset], ["styled", styled], ["toggled", toggled]] as [string, number][])
    show(n, node);
const lh = nodeH(one);
const freeRows = rows(free).length;
check("without a clamp the text takes more than two lines", rows(free).length > 2);
check("line-clamp-2: two lines, the second ends with dots", rows(two).length === 2 && nodeH(two) === 2 * lh && rows(two)[1]!.endsWith("...")
    && rows(two)[0] === rows(free)[0]);
check("the dots stay inside the box", lastX(two) < nodeW(two));
check("text that fits gets no dots", rows(fits).length === 2 && !rows(fits)[1]!.includes("..."));
check("line-clamp-1 cuts the first line", rows(one).length === 1 && nodeH(one) === lh && rows(one)[0]!.endsWith("...") && !rows(one)[0]!.endsWith(" ..."));
check("explicit newlines count as lines", rows(lines3).length === 2 && rows(lines3)[0] === "one" && rows(lines3)[1] === "two...");
check("CJK clamps per character", rows(cjk).length === 2 && rows(cjk)[1]!.endsWith("...") && lastX(cjk) < nodeW(cjk));
check("text-center centers the clamped line with its dots", firstX(centered) > 0 && Math.abs(firstX(centered) - (nodeW(centered) - lastX(centered) - (lastX(centered) - glyphs(centered)!.v[4 + (glyphs(centered)!.v[3]! - 2) * 3 + 1]!))) < 0.01);
check("a clamp on a container applies to its text", rows(inherited).length === 1 && rows(inherited)[0]!.endsWith("..."));
check("line-clamp-none on the text resets it", rows(reset).length === freeRows);
check("style lineClamp", rows(styled).length === 1 && rows(styled)[0]!.endsWith("..."));
console.log("pieces " + JSON.stringify(pieceTexts(pieces)));
check("inline pieces: the dots go on the node where the cut falls", nodeH(pieces) === lh && pieceTexts(pieces).join("").endsWith("...")
    && pieceTexts(pieces)[0] === "aaa " && pieceTexts(pieces)[2] === "");
console.log("-- line-clamp-none at runtime");
flip.value = true;
app.frame();
records = app.lastTransaction();
show("toggled", toggled);
check("removing the clamp re-lays out every line", rows(toggled).length === freeRows && nodeH(toggled) === nodeH(free));
app.stop();
console.log("done");
