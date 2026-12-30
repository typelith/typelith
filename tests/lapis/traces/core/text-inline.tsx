import { View, Text, Show } from "@lapisui/core";
import { signal } from "@lapisui/core/signals";
import { nativeNode } from "@lapisui/core/native";
import { renderNativeTest, nodeW, nodeH, nodeX, nodeY, firstChildOf, nextSiblingOf, type TxRecord } from "@lapisui/core/native-test";
// Adjacent text children under one <Text> are inline as on the Web: collapsed and wrapped as one run
// (consecutive text in a flex container is one anonymous flex item). Each text node shares the box of the run start and draws only its own piece.
// Each text node prints its lines: line number (by y), glyph count, x of the first and last glyph, ASCII glyphs turned back into characters.
const name = signal("world");
const middle = signal(false);
let toggled = 0;
let inline = 0;
let wrap = 0;
let newline = 0;
let collapse = 0;
let cjk = 0;
let truncated = 0;
let centered = 0;
let centeredOne = 0;
function App() {
    return (<View class="flex flex-col items-start gap-1 p-2 w-full h-full bg-white">
      <View class="w-40"><Text ref={(n) => (inline = nativeNode(n))}>{"Hello"}{", "}{name.value}</Text></View>
      <View class="w-14"><Text ref={(n) => (wrap = nativeNode(n))}>{"aaa bb"}{"b cc"}{" ddd"}</Text></View>
      <View class="w-40"><Text ref={(n) => (newline = nativeNode(n))} class="whitespace-pre-line">{"one"}{"\ntwo"}{" three"}</Text></View>
      <View class="w-40"><Text ref={(n) => (collapse = nativeNode(n))}>{"a  "}{"  b"}</Text></View>
      <View class="w-12"><Text ref={(n) => (cjk = nativeNode(n))}>{"你好"}{"世界你好"}</Text></View>
      <View class="w-16"><Text ref={(n) => (truncated = nativeNode(n))} class="truncate">{"abc"}{"defghijkl"}</Text></View>
      <View class="w-40 text-center"><Text ref={(n) => (centered = nativeNode(n))}>{"ab"}{"cd"}</Text></View>
      <View class="w-40"><Text ref={(n) => (toggled = nativeNode(n))}>{"left "}<Show when={middle.value}>{"middle "}</Show>{"right"}</Text></View>
      <View class="w-40 text-center"><Text ref={(n) => (centeredOne = nativeNode(n))}>abcd</Text></View>
    </View>);
}
const app = renderNativeTest(App, { width: 240, height: 420, checksum: true });
function check(name: string, ok: boolean): void {
    console.log((ok ? "ok " : "FAIL ") + name);
}
function children(node: number): number[] {
    const out: number[] = [];
    for (let c = firstChildOf(node); c !== 0; c = nextSiblingOf(c)) out.push(c);
    return out;
}
let records: TxRecord[] = [];
function glyphs(leaf: number): TxRecord | undefined {
    const g = app.groupOf(leaf);
    for (const r of records) if (r.op === "glyphs" && r.id === g) return r;
    return undefined;
}
// glyphs of one text node: [line, x, char], lines counted from 0 by y
function cells(leaf: number): [number, number, string][] {
    const r = glyphs(leaf);
    if (r === undefined) return [];
    const v = r.v;
    const out: [number, number, string][] = [];
    for (let k = 0; k < v[3]!; k++) {
        const glyph = v[4 + k * 3]!;
        const y = v[4 + k * 3 + 2]!;
        out.push([Math.round((y - 17.546875) / 24), v[4 + k * 3 + 1]!, glyph < 95 ? String.fromCharCode(glyph + 32) : "?"]);
    }
    return out;
}
function show(name: string, node: number): void {
    let line = name + " box " + nodeW(node) + "x" + nodeH(node);
    for (const c of children(node)) {
        line += " |" + nodeX(c) + "," + nodeY(c) + " " + nodeW(c) + "x" + nodeH(c);
        for (const [l, x, ch] of cells(c)) line += " " + l + ":" + x + ":" + ch;
    }
    console.log(line);
}
function text(node: number): string {
    let s = "";
    for (const c of children(node)) for (const [, , ch] of cells(c)) s += ch;
    return s;
}
function lineCount(node: number): number {
    let n = 0;
    for (const c of children(node)) for (const [l] of cells(c)) n = Math.max(n, l + 1);
    return n;
}
function sameBox(node: number): boolean {
    const cs = children(node);
    for (const c of cs) {
        if (nodeX(c) !== nodeX(cs[0]!) || nodeY(c) !== nodeY(cs[0]!) || nodeW(c) !== nodeW(cs[0]!) || nodeH(c) !== nodeH(cs[0]!)) return false;
    }
    return true;
}
// adjacent pieces of a run on the same line join end to start: the first glyph of the latter follows the last of the former
function continues(node: number): boolean {
    const cs = children(node);
    for (let k = 1; k < cs.length; k++) {
        const prev = cells(cs[k - 1]!);
        const next = cells(cs[k]!);
        if (prev.length === 0 || next.length === 0) continue;
        const a = prev[prev.length - 1]!;
        const b = next[0]!;
        if (a[0] === b[0] && !(b[1] > a[1])) return false;
    }
    return true;
}
app.traceTransactions(true);
console.log("-- mount");
app.frame();
records = app.lastTransaction();
console.log("checksum " + app.checksum());
for (const [n, node] of [["inline", inline], ["wrap", wrap], ["newline", newline], ["collapse", collapse], ["cjk", cjk], ["truncate", truncated], ["center", centered], ["toggled", toggled]] as [string, number][])
    show(n, node);
check("three expressions stay on one line", lineCount(inline) === 1 && nodeH(inline) === 24 && text(inline) === "Hello, world");
check("the text nodes share one box", sameBox(inline) && sameBox(wrap) && sameBox(cjk));
check("each piece continues where the previous one ended", continues(inline) && continues(collapse) && continues(centered));
// "aaa bbb" does not fit in 56px: the first two letters of bbb are in the first node and the whole word moves to line 2; the trailing space hangs and is not drawn
check("line breaking runs over the whole paragraph", text(wrap) === "aaabbb ccddd" && lineCount(wrap) === 3 && nodeH(wrap) === 72);
check("a word split across two nodes is not broken", cells(children(wrap)[0]!)[3]![0] === 1 && cells(children(wrap)[0]!)[3]![1] === 0 && cells(children(wrap)[1]!)[0]![0] === 1);
check("an explicit newline in a later node breaks the paragraph", lineCount(newline) === 2 && cells(children(newline)[1]!)[0]![1] === 0);
check("spaces collapse across nodes", text(collapse) === "a b" && cells(children(collapse)[1]!).length === 1);
check("CJK breaks across nodes", lineCount(cjk) === 2 && nodeH(cjk) === 48);
check("truncate cuts the whole paragraph and the dots follow the cut", text(truncated) === "abcdef..." && cells(children(truncated)[0]!).length === 3 && cells(children(truncated)[1]!).length === 6);
const split = cells(children(centered)[0]!).concat(cells(children(centered)[1]!)).map((c) => c[1]);
const one = cells(children(centeredOne)[0]!).map((c) => c[1]);
check("text-center centers the whole line like a single text node", split.length === 4 && split.every((x, k) => x === one[k]));
check("text around an empty Show is one line", text(toggled) === "left right" && lineCount(toggled) === 1 && continues(toggled));
console.log("-- a later node changes");
name.value = "everyone and more";
app.frame();
records = app.lastTransaction();
show("inline", inline);
const grown = cells(children(inline)[2]!);
check("the paragraph re-wraps when a later node grows", text(inline) === "Hello, everyone andmore" && lineCount(inline) === 2 && nodeH(inline) === 48 && sameBox(inline)
    && grown[grown.length - 4]![0] === 1 && grown[grown.length - 4]![1] === 0);
console.log("-- a node is inserted into the paragraph");
middle.value = true;
app.frame();
records = app.lastTransaction();
show("toggled", toggled);
check("the inserted node joins the paragraph", text(toggled) === "left middle right" && children(toggled).length === 3 && lineCount(toggled) === 1
    && continues(toggled) && sameBox(toggled));
console.log("-- the node is removed again");
middle.value = false;
app.frame();
records = app.lastTransaction();
show("toggled", toggled);
check("the remaining nodes close up", text(toggled) === "left right" && lineCount(toggled) === 1 && continues(toggled));
app.stop();
console.log("done");
