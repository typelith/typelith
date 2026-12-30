// pointer-events-none / pointer-events-auto: hit testing skips nodes whose effective value is none (CSS semantics: inherited, a child writing auto restores it),
// clicks pass through to siblings and parents below; switching class changes hits accordingly. The event log and hitTest results match line by line between Node and native.
import { View } from "@lapisui/core";
import { Button } from "@lapisui/primitives/button";
import { signal } from "@lapisui/core/signals";
import { reg, h, nearest as nm, absX, absY } from "./trace-nodes.js";
import { renderNativeTest, hitTest, nodeW, nodeH } from "@lapisui/core/native-test";
const passThrough = signal(true);
function App() {
    return (<View ref={reg("root")} onClick={() => console.log("  root clicked")} class="relative w-full h-full">
      <Button ref={reg("under")} onClick={() => console.log("  under clicked")} class="absolute left-0 top-0 w-40 h-20">Under</Button>
      <View ref={reg("veil")} onClick={() => console.log("  veil clicked")} class={["absolute left-0 top-0 w-40 h-40", passThrough.value && "pointer-events-none"]}>
        <View ref={reg("deco")} onClick={() => console.log("  deco clicked")} class="w-10 h-10"/>
        <View ref={reg("live")} onClick={() => console.log("  live clicked")} class="pointer-events-auto absolute left-20 top-0 w-10 h-10"/>
      </View>
      <View ref={reg("panel")} onClick={() => console.log("  panel clicked")} class="absolute left-50 top-0 w-40 h-40 pointer-events-none">
        <View ref={reg("inner")} onClick={() => console.log("  inner clicked")} class="w-20 h-20"/>
      </View>
    </View>);
}
const app = renderNativeTest(App, { width: 400, height: 300 });
function probe(label: string, x: number, y: number): void {
    console.log(label + " hit " + nm(hitTest(h("root"), x, y)));
    app.click(x, y);
}
function report(): void {
    probe("deco over under", absX(h("deco")) + 2, absY(h("deco")) + 2);
    probe("veil over under", 60, 10);
    probe("veil over root", 10, 120);
    probe("live (auto inside none)", absX(h("live")) + 2, absY(h("live")) + 2);
    probe("inner (inherits none)", absX(h("inner")) + 2, absY(h("inner")) + 2);
}
app.frame();
console.log("live " + absX(h("live")) + " " + absY(h("live")) + " " + nodeW(h("live")) + " " + nodeH(h("live")));
console.log("-- veil pointer-events-none");
report();
console.log("-- veil takes pointer events again");
passThrough.value = false;
app.frame();
report();
console.log("-- and back to none");
passThrough.value = true;
app.frame();
report();
app.stop();
