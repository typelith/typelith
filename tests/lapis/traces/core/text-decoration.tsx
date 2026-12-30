import { View, Text } from "@lapisui/core";
import { signal } from "@lapisui/core/signals";
import { nativeNode } from "@lapisui/core/native";
import { renderNativeTest, firstChildOf, type TxRecord } from "@lapisui/core/native-test";
// italic and underline / line-through / overline agree on the three targets.
// italic: inherited as in CSS; the embedded font has no italic face, so it is synthesized (glyph shear, advance unchanged), and the font of the glyph record carries the ITALIC bit.
// Decorations: the font of the glyph record carries the decoration bit and each line ends with an end-of-line marker (glyph number 0xffffffff, x = line end); the compositor draws from the first glyph to the end.
// Decoration propagation as in CSS: an ancestor's decoration is drawn on descendant text and a descendant's no-underline cannot remove it; absolutely positioned descendants do not inherit.
const flip = signal(false);
let plain = 0;
let italic = 0;
let inheritedItalic = 0;
let notItalic = 0;
let under = 0;
let through = 0;
let over = 0;
let propagated = 0;
let cannotCancel = 0;
let absolute = 0;
let centered = 0;
let wrapped = 0;
let truncated = 0;
let spaced = 0;
let toggled = 0;
function App() {
    return (<View class="flex flex-col items-start gap-1 p-2 w-full h-full bg-white">
      <Text ref={(n) => (plain = nativeNode(n))}>abcde</Text>
      <Text ref={(n) => (italic = nativeNode(n))} class="italic">abcde</Text>
      <View class="italic">
        <Text ref={(n) => (inheritedItalic = nativeNode(n))}>abcde</Text>
        <Text ref={(n) => (notItalic = nativeNode(n))} class="not-italic">abcde</Text>
      </View>
      <Text ref={(n) => (under = nativeNode(n))} class="underline">abcde</Text>
      <Text ref={(n) => (through = nativeNode(n))} class="line-through">abcde</Text>
      <Text ref={(n) => (over = nativeNode(n))} class="overline">abcde</Text>
      <View class="underline relative">
        <Text ref={(n) => (propagated = nativeNode(n))}>abcde</Text>
        <Text ref={(n) => (cannotCancel = nativeNode(n))} class="no-underline">abcde</Text>
        <View class="absolute left-0 top-0">
          <Text ref={(n) => (absolute = nativeNode(n))}>abs</Text>
        </View>
      </View>
      <View class="w-40 text-center underline">
        <Text ref={(n) => (centered = nativeNode(n))}>abc</Text>
      </View>
      <View class="w-[90px] underline">
        <Text ref={(n) => (wrapped = nativeNode(n))}>aaaa bbbb cccc</Text>
      </View>
      <View class="w-16">
        <Text ref={(n) => (truncated = nativeNode(n))} class="truncate underline">abcdefghijkl</Text>
      </View>
      <Text ref={(n) => (spaced = nativeNode(n))} class="underline tracking-widest italic">abcde</Text>
      <Text ref={(n) => (toggled = nativeNode(n))} class={flip.value ? "italic underline" : ""}>abcde</Text>
    </View>);
}
const app = renderNativeTest(App, { width: 240, height: 480, checksum: true });
function check(name: string, ok: boolean): void {
    console.log((ok ? "ok " : "FAIL ") + name);
}
function near(a: number, b: number): boolean {
    return Math.abs(a - b) < 0.01;
}
const ITALIC = 0x100;
const UNDERLINE = 0x200;
const LINE_THROUGH = 0x400;
const OVERLINE = 0x800;
const LINE_END = 0xffffffff;
let records: TxRecord[] = [];
function glyphs(node: number): TxRecord | undefined {
    const g = app.groupOf(firstChildOf(node));
    for (const r of records) if (r.op === "glyphs" && r.id === g) return r;
    return undefined;
}
function font(node: number): number {
    const r = glyphs(node);
    return r === undefined ? -1 : r.v[2]!;
}
// glyph x (without the end-of-line marker)
function xs(node: number): number[] {
    const r = glyphs(node);
    const out: number[] = [];
    if (r === undefined) return out;
    for (let k = 0; k < r.v[3]!; k++) if (r.v[4 + k * 3]! !== LINE_END) out.push(r.v[4 + k * 3 + 1]!);
    return out;
}
// decoration segment of each line [start x, end x, baseline y]
function lines(node: number): number[][] {
    const r = glyphs(node);
    const out: number[][] = [];
    if (r === undefined) return out;
    let first = -1;
    for (let k = 0; k < r.v[3]!; k++) {
        const g = r.v[4 + k * 3]!;
        const x = r.v[4 + k * 3 + 1]!;
        if (g === LINE_END) {
            out.push([first, x, r.v[4 + k * 3 + 2]!]);
            first = -1;
        } else if (first < 0) first = x;
    }
    return out;
}
function show(name: string, node: number): void {
    console.log(name + " font " + font(node).toString(16) + " x " + JSON.stringify(xs(node)) + " lines " + JSON.stringify(lines(node)));
}
app.traceTransactions(true);
console.log("-- mount");
app.frame();
records = app.lastTransaction();
const before = app.checksum();
console.log("checksum " + before);
for (const [name, node] of [["plain", plain], ["italic", italic], ["inheritedItalic", inheritedItalic], ["notItalic", notItalic], ["under", under], ["through", through],
    ["over", over], ["propagated", propagated], ["cannotCancel", cannotCancel], ["absolute", absolute], ["centered", centered], ["wrapped", wrapped],
    ["truncated", truncated], ["spaced", spaced], ["toggled", toggled]] as [string, number][])
    show(name, node);
const fs = 16;
const plainEnd = xs(plain)[4]! + (xs(plain)[4]! - xs(plain)[3]!); // 'e' and 'd' have the same width (Liberation Sans: both 0.556em)
check("plain text has no flags and no line ends", font(plain) === 0 && lines(plain).length === 0);
check("italic sets the italic bit and keeps the advances", font(italic) === ITALIC && JSON.stringify(xs(italic)) === JSON.stringify(xs(plain)));
check("italic is inherited; not-italic resets it", font(inheritedItalic) === ITALIC && font(notItalic) === 0);
check("underline: one line from the first glyph to the end of the text", font(under) === UNDERLINE && lines(under).length === 1 && lines(under)[0]![0] === 0 && near(lines(under)[0]![1]!, plainEnd));
check("line-through and overline set their own bits", font(through) === LINE_THROUGH && font(over) === OVERLINE && lines(through).length === 1 && lines(over).length === 1);
check("an ancestor's underline is drawn under the descendant's text", font(propagated) === UNDERLINE);
check("no-underline cannot cancel a propagated underline", font(cannotCancel) === UNDERLINE);
check("an absolutely positioned descendant does not get it", font(absolute) === 0);
check("text-center: the line starts at the centred offset", near(lines(centered)[0]![0]!, xs(centered)[0]!) && near(lines(centered)[0]![1]! - lines(centered)[0]![0]!, xs(plain)[3]!));
// "aaaa bbbb cccc" wraps into two lines in 90px; the second line "cccc" is 4 × 8px wide (c is 0.5em)
check("one segment per wrapped line", lines(wrapped).length === 2 && lines(wrapped)[1]![2]! > lines(wrapped)[0]![2]! && lines(wrapped)[1]![0] === 0 && near(lines(wrapped)[1]![1]!, 32));
check("truncate: the line ends inside the box after the dots", lines(truncated).length === 1 && lines(truncated)[0]![1]! <= 64 && lines(truncated)[0]![1]! > xs(truncated)[xs(truncated).length - 1]!);
check("letter-spacing is part of the underlined width", font(spaced) === (ITALIC | UNDERLINE) && near(lines(spaced)[0]![1]!, plainEnd + 5 * 0.1 * fs));
console.log("-- italic underline at runtime");
flip.value = true;
app.frame();
records = app.lastTransaction();
show("toggled", toggled);
check("runtime class change re-emits the glyphs", font(toggled) === (ITALIC | UNDERLINE) && lines(toggled).length === 1);
check("the pixels change", app.checksum() !== before);
app.stop();
console.log("done");
