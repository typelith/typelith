import { Theme, Portal, View, Input } from "@lapisui/core";
import { signal } from "@lapisui/core/signals";
import { nativeNode } from "@lapisui/core/native";
import { renderNativeTest, styleField } from "@lapisui/core/native-test";
import { presented } from "@lapisui/core/compositor";

const outer = signal("#ff0000"), fixed = signal(true), go = signal(false);
let parent = 0, child = 0, portal = 0, input = 0;
function App() {
  return <Theme.Provider value={outer.value ? { colors: { primary: outer.value, caret: outer.value } } : {}}>
    <View ref={n => parent = nativeNode(n)}
      class={["size-20 bg-primary transition-transform duration-200 ease-[spring(0.6)]", go.value ? "scale-[2]" : "scale-100"]}>
      <Theme.Provider value={fixed.value ? { colors: { primary: "#008000" } } : {}}>
        <View ref={n => child = nativeNode(n)}
          class={["size-4 bg-primary transition-transform duration-200 ease-linear", go.value ? "scale-[2]" : "scale-100"]}/>
      </Theme.Provider>
      <Input ref={n => input = nativeNode(n)} class="caret-[#00ff00]"/>
    </View>
    <Portal><View ref={n => portal = nativeNode(n)} class="size-4 bg-primary"/></Portal>
  </Theme.Provider>;
}
const app = renderNativeTest(App, { width: 320, height: 240 });
function colors(): void {
  app.frame();
  // field_at reserves seven legacy columns before caretColor (150 + 7).
  console.log([styleField(parent, 20), styleField(child, 20), styleField(portal, 20), styleField(input, 157)]
    .map(n => n.toString(16)).join(" "));
}
colors();
const a = parent, b = child, c = portal, d = input;
outer.value = "#0000ff";
colors();
fixed.value = false;
colors();
outer.value = "";
colors();
console.log("stable", parent === a && child === b && portal === c && input === d);
console.log("easing", styleField(parent, 33), styleField(child, 33));
go.value = true;
app.frame(0);
let peak = 1, plainPeak = 1, last = 0, plain = 0;
for (let i = 1; i <= 500; i++) {
  app.frame(4);
  last = presented(app.groupOf(parent))?.scaleX ?? -1;
  // presented() reports window transforms. Compare the local scale to CSS.
  plain = (presented(app.groupOf(child))?.scaleX ?? -1) / last;
  peak = Math.max(peak, last);
  plainPeak = Math.max(plainPeak, plain);
  if (i === 25) console.log("plain halfway", Math.round(plain * 100));
}
console.log("peak x1000", Math.round(peak * 1000), Math.round(plainPeak * 1000));
console.log("final", last, plain);
app.stop();
