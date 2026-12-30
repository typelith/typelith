import { Input, Scroll, View, refresh, type InputElement } from "@lapisui/core";
import { computed, defer, signal } from "@lapisui/core/signals";
import { nativeNode } from "@lapisui/core/native";
import { activeElement, renderNativeTest, scrollTo, scrollTop } from "@lapisui/core/native-test";

let input!: InputElement;
let list = 0;
let live = 0;
let edits = 0;
let multiplier = 1;
let field = "draft";
const count = signal(3);
const total = computed(() => count.value * multiplier);

function App() {
  live++;
  defer(() => { live--; });
  return <View class="flex flex-col">
    <Input id={field} ref={el => { input = el; }} onInput={() => { edits++; }} />
    <Scroll id="list" ref={el => { list = nativeNode(el); }} class="h-40 overflow-y-auto">
      <View class="h-96 shrink-0">{total.value}</View>
    </Scroll>
  </View>;
}
const app = renderNativeTest(App, {width: 300, height: 300});
app.frame();
input.value = "draft text";
input.setSelectionRange(2, 6, "backward");
input.focus();
scrollTo(list, {top: 60, behavior: "instant"});
app.frame();
app.frame();
if (scrollTop(list) !== 60 || total.value !== 3) throw new Error("missing initial layout");
multiplier = 2;
refresh();
await Promise.resolve();
app.frame();
app.frame();
if (scrollTop(list) !== 60 || activeElement() !== nativeNode(input)) throw new Error("lost scroll or focus");
if (input.value !== "draft text" || input.selectionStart !== 2 || input.selectionEnd !== 6 ||
    input.selectionDirection !== "backward" || edits !== 0) throw new Error("draft or selection mismatch");
if (live !== 1 || total.peek() !== 6) throw new Error("duplicate lifetime or stale memo");
field = "different";
refresh();
await Promise.resolve();
app.frame();
function checkReplacement(el: InputElement): void {
  if (el.value !== "" || activeElement() === nativeNode(el)) throw new Error("restored a deleted field");
}
checkReplacement(input);
app.stop();
console.log("refresh state OK");
