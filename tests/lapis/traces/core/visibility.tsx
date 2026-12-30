// visible / invisible: invisible nodes keep their layout space but do not paint themselves (background, border, text) and are not hit; visibility inherits as in CSS,
// and a child writing visible paints and hits as usual. Layout boxes, hitTest, the click log and per-frame pixel checksums match line by line between Node and native.
import { View, Text } from "@lapisui/core";
import { signal } from "@lapisui/core/signals";
import { reg, h, nearest as nm, absX, absY } from "./trace-nodes.js";
import { renderNativeTest, hitTest, nodeW, nodeH } from "@lapisui/core/native-test";
const hidden = signal(false);
const keepBadge = signal(false);
const faded = signal(false);
function App() {
    return (<View ref={reg("root")} onClick={() => console.log("  root clicked")} class="flex flex-col gap-2 p-2 w-full h-full bg-white">
      <View ref={reg("card")} onClick={() => console.log("  card clicked")} class={["flex flex-row gap-2 p-2 h-20 bg-red-500 border-2 border-black text-white", hidden.value && "invisible", faded.value && "opacity-0"]}>
        <Text ref={reg("label")} class="w-24">Label</Text>
        <View ref={reg("badge")} onClick={() => console.log("  badge clicked")} class={["w-10 h-10 bg-blue-500", keepBadge.value && "visible"]}/>
      </View>
      <View ref={reg("after")} onClick={() => console.log("  after clicked")} class="h-10 bg-green-500"/>
    </View>);
}
const app = renderNativeTest(App, { width: 300, height: 200, checksum: true });
function boxOf(n: number): string {
    return absX(n) + " " + absY(n) + " " + nodeW(n) + " " + nodeH(n);
}
function probe(label: string, n: number): void {
    const x = absX(n) + 3;
    const y = absY(n) + 3;
    console.log(label + " hit " + nm(hitTest(h("root"), x, y)));
    app.click(x, y);
}
function report(): number {
    app.frame();
    const sum = app.checksum();
    console.log("checksum " + sum);
    console.log("card " + boxOf(h("card")) + " / badge " + boxOf(h("badge")) + " / after " + boxOf(h("after")));
    probe("card", h("card"));
    probe("label", h("label"));
    probe("badge", h("badge"));
    probe("after", h("after"));
    return sum;
}
console.log("-- all visible");
const start = report();
console.log("-- card invisible: same boxes, nothing of the card painted or hit");
hidden.value = true;
const gone = report();
console.log("differs from start " + (gone !== start));
console.log("-- the same pixels as opacity-0 on the card (background, border and text all gone)");
hidden.value = false;
faded.value = true;
app.frame();
console.log("same as opacity-0 " + (app.checksum() === gone));
faded.value = false;
hidden.value = true;
console.log("-- badge visible inside the invisible card");
keepBadge.value = true;
const badge = report();
console.log("differs from invisible " + (badge !== gone));
console.log("-- card visible again");
hidden.value = false;
keepBadge.value = false;
console.log("same as start " + (report() === start));
app.stop();
