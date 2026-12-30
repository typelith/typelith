import { View, Text, Link } from "@lapisui/core";
import { Button } from "@lapisui/primitives/button";
import { signal } from "@lapisui/core/signals";
import { nativeNode } from "@lapisui/core/native";
import { renderNativeTest, firstChildOf, nextSiblingOf, screenX, screenY, nodeW, nodeH, inlineRects, type TxRecord } from "@lapisui/core/native-test";
// <Link> is an inline span with link semantics: across lines there is one piece per line, both hit the same link,
// both lines change color on hover and the pointer is pointer; after Tab focus each line draws its own focus ring (the ring in the inline line); Enter activates, Space does not;
// an inline component (a button inside text) is its own subtree: clicking it hits it and the event bubbles to the enclosing span and paragraph owner; a component cut by line-clamp is not drawn, not hittable and not in Tab order.
const log: string[] = [];
const width = signal(160);
let para = 0;
let link = 0;
let button = 0;
let clamped = 0;
let late = 0;
function App() {
    return (<View class="flex flex-col items-start gap-3 p-2 w-full h-full bg-white">
      <Text ref={(n) => (para = nativeNode(n))} class="w-[160px]" onClick={() => log.push("para")}>
        Read <Link ref={(n) => (link = nativeNode(n))} class="text-blue-600 hover:text-red-600 underline" onClick={() => log.push("link")}>the rich text design</Link> or press <Button ref={(n) => (button = nativeNode(n))} class="px-2 bg-gray-100 rounded" onClick={() => log.push("button")}>Add</Button> now.
      </Text>
      <Text ref={(n) => (clamped = nativeNode(n))} class="w-[120px] line-clamp-1">one <Button class="px-1">A</Button> two three <Button ref={(n) => (late = nativeNode(n))} class="px-1">B</Button> four</Text>
      <Text style={{ width: width.value }}>tail <Link onClick={() => log.push("second")}>second</Link></Text>
    </View>);
}
const app = renderNativeTest(App, { width: 240, height: 240, checksum: true });
function check(name: string, ok: boolean): void {
    console.log((ok ? "ok " : "FAIL ") + name);
}
function inlineOf(node: number): TxRecord | undefined {
    const g = app.groupOf(node);
    for (const r of app.lastTransaction()) if (r.op === "inline" && r.id === g) return r;
    return undefined;
}
function glyphsOf(text: number): TxRecord | undefined {
    const g = app.groupOf(text);
    for (const r of app.lastTransaction()) if (r.op === "glyphs" && r.id === g) return r;
    return undefined;
}
app.traceTransactions(true);
console.log("-- mount");
app.frame();
console.log("checksum " + app.checksum());
const rects = inlineRects(link);
check("the link wraps: one rect per line", rects.length === 8);
const x0 = screenX(link), y0 = screenY(link);
// the middle of each line's slice of the link
const lx = (k: number): number => x0 + rects[k * 4]! + 4;
const ly = (k: number): number => y0 + rects[k * 4 + 1]! + rects[k * 4 + 3]! / 2;
console.log("-- hover the link's second line");
app.move(lx(1), ly(1));
app.frame();
check("the pointer cursor over a link", app.cursor === "pointer");
check("hover: the link's text turns red on both lines", glyphsOf(firstChildOf(link))?.v[0] === 0xdc2626ff);
console.log("-- click both lines of the link, the button, the owner's text");
app.click(lx(0), ly(0));
app.click(lx(1), ly(1));
app.click(screenX(button) + 3, screenY(button) + 3);
app.click(screenX(para) + 2, screenY(para) + 8);
console.log("events " + log.join(" "));
check("each line of the link hits the link; the button hits the button; all bubble to the owner", log.join(" ") === "link para link para button para para");
log.length = 0;
console.log("-- Tab to the link: a focus ring per line; Space does nothing, Enter activates");
app.move(230, 230);
app.tab();
app.frame();
const ring = inlineOf(link);
let rings = 0;
if (ring !== undefined) for (let j = 0; j < ring.v[0]!; j++) if (ring.v[1 + j * 10] === 3) rings++;
check("two rings, one per line", rings === 2);
app.press(" ");
app.press("Enter");
check("Enter activates the link, Space does not", log.join(" ") === "link para");
log.length = 0;
app.tab();
app.press("Enter");
check("Tab goes from the link to the button inside the text (document order)", log.join(" ") === "button para");
log.length = 0;
console.log("-- line-clamp cuts the second button");
check("the cut button has no box", nodeW(late) === 0 && nodeH(late) === 0);
// from "Add": the kept button A, then (skipping the cut button B) the link in the last paragraph
app.tab();
app.tab();
app.press("Enter");
check("the cut button is not in the Tab order", log.join(" ") === "second");
app.stop();
console.log("done");
