import { View, Text } from "@lapisui/core";
import { signal } from "@lapisui/core/signals";
import { nativeNode } from "@lapisui/core/native";
// requestAnimationFrame / cancelAnimationFrame come from @lapisui/core/native-test (scheduled by lapis's frame loop),
// not from globals of the lith runtime.
// requestAnimationFrame and size observation are part of the UI frame: rAF runs before layout with the frame's time, and signals written go into the same frame's transaction;
// requests made inside a callback go to the next frame; cancellation. ResizeObserver reports content box / border box after layout, always on the first frame, not when unchanged, and again in the same frame when the callback changed layout
// (two columns following the container width); unobserve / disconnect; removed nodes are no longer reported. Node calls, transactions and logs match line by line on both sides.
import { Show } from "@lapisui/core";
import { renderNativeTest, traceNodeCalls, ResizeObserver, requestAnimationFrame, cancelAnimationFrame, type ResizeObserverEntry } from "@lapisui/core/native-test";
const width = signal(100);
const cols = signal(1);
const label = signal("idle");
const shown = signal(true);
let box = 0;
let inner = 0;
let gone = 0;
function App() {
    return (<View class="flex flex-col gap-2 p-2">
      <View ref={(n) => (box = nativeNode(n))} style={{ width: width.value }} class="p-3 border-2 bg-white">
        <Text ref={(n) => (inner = nativeNode(n))}>{label.value + " cols=" + cols.value}</Text>
      </View>
      <Show when={shown.value}>
        <View ref={(n) => (gone = nativeNode(n))} class="h-4 w-8 bg-red-500"/>
      </Show>
    </View>);
}
traceNodeCalls(true);
const app = renderNativeTest(App, { width: 300, height: 200, checksum: true });
// print the framebuffer checksum after each frame (Node uses the same compositor thread, so pixels are part of the comparison and of .expected)
function sum(): void {
    console.log("checksum " + app.checksum());
}
app.traceTransactions(true);
function show(tag: string, entries: ResizeObserverEntry[]): void {
    for (const e of entries) {
        const r = e.contentRect;
        console.log(tag, e.target === box ? "box" : e.target === inner ? "inner" : e.target === gone ? "gone" : "?", "content", r.x, r.y, r.width, r.height, r.right, r.bottom, "cbs", e.contentBoxSize[0]!.inlineSize, e.contentBoxSize[0]!.blockSize, "bbs", e.borderBoxSize[0]!.inlineSize, e.borderBoxSize[0]!.blockSize);
    }
}
const ro = new ResizeObserver((entries, obs) => {
    show("ro", entries);
    console.log("same observer", obs === ro);
    // split into two columns once the width reaches 200 (layout changed: reported again in the same frame)
    for (const e of entries)
        if (e.target === box)
            (cols.value = e.contentRect.width >= 200 ? 2 : 1);
});
ro.observe(box);
ro.observe(inner);
const rb = new ResizeObserver((entries) => show("border", entries));
rb.observe(box, { box: "border-box" });
rb.observe(gone);
console.log("frame 1");
app.frame();
sum();
console.log("frame 2 (nothing changed)");
app.frame();
sum();
let frames = 0;
let t0 = -1;
function tick(t: number): void {
    if (t0 < 0)
        t0 = t;
    frames++;
    (width.value = 100 + frames * 40);
    (label.value = "tick " + frames + " at " + (t - t0));
    if (frames < 4)
        requestAnimationFrame(tick);
}
requestAnimationFrame(tick);
const dead = requestAnimationFrame(() => console.log("cancelled ran!"));
cancelAnimationFrame(dead);
for (let i = 3; i <= 7; i++) {
    console.log("frame " + i);
    app.frame();
    sum();
}
console.log("ticks", frames);
console.log("unobserve inner, remove the red box");
ro.unobserve(inner);
(shown.value = false);
(label.value = "x");
app.frame();
sum();
rb.disconnect();
(width.value = 90);
app.frame();
sum();
try {
    ro.observe(gone);
}
catch (e) {
    console.log("observe a removed node:", e instanceof TypeError);
}
app.stop();
