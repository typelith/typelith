import { View, Text } from "@lapisui/core";
import { nativeNode } from "@lapisui/core/native";
import { renderNativeTest, nodeW, nodeH, firstChildOf, type TxRecord } from "@lapisui/core/native-test";
// whitespace-pre | pre-wrap | pre-line, break-normal | words | all | keep, wrap-break-word | anywhere | normal agree on the three targets.
// Each text node prints its lines: line number (by y), glyph count, x of the first and last glyph, ASCII glyphs turned back into characters.
let pre = 0;
let preWrap = 0;
let preLine = 0;
let normal = 0;
let breakAll = 0;
let breakWords = 0;
let anywhere = 0;
let wordsRow = 0;
let keep = 0;
let cjk = 0;
let reset = 0;
function App() {
    return (<View class="flex flex-col gap-1 p-2 w-full h-full bg-white">
      <View class="w-24"><Text ref={(n) => (pre = nativeNode(n))} class="whitespace-pre">{"a  b c d e f g\n  c d"}</Text></View>
      <View class="w-16"><Text ref={(n) => (preWrap = nativeNode(n))} class="whitespace-pre-wrap">{"one  two three\n  x"}</Text></View>
      <View class="w-24"><Text ref={(n) => (preLine = nativeNode(n))} class="whitespace-pre-line">{"a    b  \n   c  d"}</Text></View>
      <View class="w-16"><Text ref={(n) => (normal = nativeNode(n))}>supercalifragilistic</Text></View>
      <View class="w-16"><Text ref={(n) => (breakAll = nativeNode(n))} class="break-all">ab supercalifragilistic</Text></View>
      <View class="w-16"><Text ref={(n) => (breakWords = nativeNode(n))} class="break-words">ab supercalifragilistic</Text></View>
      <View class="flex flex-row w-4"><Text ref={(n) => (anywhere = nativeNode(n))} class="wrap-anywhere">abcdef</Text></View>
      <View class="flex flex-row w-4"><Text ref={(n) => (wordsRow = nativeNode(n))} class="wrap-break-word">abcdef</Text></View>
      <View class="w-12"><Text ref={(n) => (keep = nativeNode(n))} class="break-keep">{"你好世界你好世界"}</Text></View>
      <View class="w-12"><Text ref={(n) => (cjk = nativeNode(n))}>{"你好世界你好世界"}</Text></View>
      <View class="w-16 break-all"><Text ref={(n) => (reset = nativeNode(n))} class="break-normal wrap-normal">supercalifragilistic</Text></View>
    </View>);
}
const app = renderNativeTest(App, { width: 240, height: 480, checksum: true });
function check(name: string, ok: boolean): void {
    console.log((ok ? "ok " : "FAIL ") + name);
}
function glyphs(node: number): TxRecord | undefined {
    const g = app.groupOf(firstChildOf(node));
    for (const r of app.lastTransaction()) if (r.op === "glyphs" && r.id === g) return r;
    return undefined;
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
function lines(node: number): string {
    const r = glyphs(node);
    if (r === undefined) return "none";
    const v = r.v;
    const n = v[3]!;
    let out = "";
    let y = -1;
    let text = "";
    let first = 0;
    let last = 0;
    let count = 0;
    const flush = (): void => { out += " [" + count + " " + first + ".." + last + " " + JSON.stringify(text) + "]"; };
    for (let k = 0; k < n; k++) {
        const glyph = v[4 + k * 3]!;
        const x = v[4 + k * 3 + 1]!;
        const gy = v[4 + k * 3 + 2]!;
        if (gy !== y) {
            if (k > 0) flush();
            y = gy;
            first = x;
            text = "";
            count = 0;
        }
        last = x;
        count++;
        text += glyph < 95 ? String.fromCharCode(glyph + 32) : "?";
    }
    if (n > 0) flush();
    return "box " + nodeW(node) + "x" + nodeH(node) + out;
}
app.traceTransactions(true);
console.log("-- mount");
app.frame();
console.log("checksum " + app.checksum());
for (const [name, node] of [["pre", pre], ["pre-wrap", preWrap], ["pre-line", preLine], ["normal", normal], ["break-all", breakAll], ["break-words", breakWords],
    ["wrap-anywhere", anywhere], ["wrap-break-word", wordsRow], ["break-keep", keep], ["cjk", cjk], ["break-normal", reset]] as [string, number][])
    console.log(name + " " + lines(node));
check("pre: only the newline breaks", lineCount(pre) === 2);
check("pre-wrap: wraps and keeps the newline", lineCount(preWrap) >= 3);
check("pre-line: two lines", lineCount(preLine) === 2);
check("normal: a long word overflows on one line", lineCount(normal) === 1);
check("break-all: the word is split", lineCount(breakAll) > 2);
check("break-words: the word is split", lineCount(breakWords) > 2);
check("wrap-anywhere: min-content shrinks to one letter", nodeW(anywhere) < nodeW(wordsRow));
check("break-keep: CJK stays on one line", lineCount(keep) === 1 && lineCount(cjk) > 1);
check("break-normal resets an inherited break-all", lineCount(reset) === 1);
app.stop();
console.log("done");
