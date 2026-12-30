import { View, Text, Input, Scroll, a11y } from "@lapisui/core";
import { Button } from "@lapisui/primitives/button";
import { signal } from "@lapisui/core/signals";
import { nativeNode } from "@lapisui/core/native";
import { renderNativeTest, accessibility, focus, scrollTop } from "@lapisui/core/native-test";
// Accessibility on the native headless host (reference renderer): the TS semantic core sends changed records to Rust each frame, Rust adds geometry and builds the AccessKit TreeUpdate,
// and the same increments are applied to a headless accesskit_consumer copy. Comparison: the snapshot TS records write under screen reader filtering equals the AccessKit copy's snapshot line by line.
// Screen reader actions go through the platform input queue (kind 22, injectEvent playing the macOS ActionHandler) to the same route as perform() of the test host; a scroll container's offset is
// a translation on it (child screen frames move, the container does not); aria-live announcements come after the increment of the same frame.
const saves = signal(0);
const auto = signal(false);
const name = signal("");
let save = 0;
let box = 0;
let field = 0;
let list = 0;
let row7 = 0;
function App() {
  const rows: number[] = [];
  for (let i = 0; i < 12; i++) rows.push(i);
  return (<View class="flex flex-col gap-2 p-2 w-full h-full bg-white">
    <Text use={[a11y({ role: "heading", level: 1 })]} class="text-lg">设置</Text>
    <View class="flex flex-row gap-2">
      <Button ref={(n) => (save = nativeNode(n))} class="h-8 w-16 border" onClick={() => { saves.value = saves.value + 1; }}>保存</Button>
      <View use={[a11y({ role: "checkbox", get checked() { return auto.value; }, tabIndex: 0 })]} ref={(n) => (box = nativeNode(n))} class="h-8 w-24"
        onClick={() => { auto.value = !auto.value; }}><Text>自动保存</Text></View>
    </View>
    <Text use={[a11y({ role: "status" })]}>{"已保存 " + saves.value + " 次"}</Text>
    <Input use={[a11y({ label: "名字" })]} ref={(n) => (field = nativeNode(n))} class="w-40 h-8 border" value={name.value}
      onInput={(e) => { name.value = e.currentTarget.value; }} />
    <Scroll use={[a11y({ label: "列表" })]} ref={(n) => (list = nativeNode(n))} class="h-20 w-40 border">
      {rows.map((i) => <Text ref={(n) => { if (i === 7) row7 = nativeNode(n); }} class="h-8">{"第 " + i + " 行"}</Text>)}
    </Scroll>
  </View>);
}
const semantics = accessibility();
semantics.enable();
const app = renderNativeTest(App, { width: 240, height: 360 });
function parity(what: string): void {
  const ts = semantics.tree(), ak = semantics.platformTree(false);
  console.log("parity " + what + " " + (ts === ak ? "ok" : "MISMATCH\n" + ts + "--\n" + ak));
}
async function main(): Promise<void> {
app.frame();
app.frame();
console.log("active " + semantics.active);
console.log("-- AccessKit (device pixels)");
console.log(semantics.platformTree(true));
parity("initial");

console.log("-- screen-reader actions (kind 22)");
// Click (AXPress) on the button: onClick; the polite announcement of status comes after 120 ms of quiet
app.injectEvent(22, 0, 0, save, 0);
app.frame();
app.frame();
console.log("announced right away: " + JSON.stringify(semantics.announcements()));
// polite announcements use the host timer (real time)
await app.waitIoAsync(300);
console.log(semantics.announcements());
// Click on role=checkbox; the Focus action moves keyboard focus
app.injectEvent(22, 0, 0, box, 0);
app.injectEvent(22, 0, 0, field, 1);
app.frame();
app.frame();
console.log(semantics.platformTree(false));
parity("after actions");
// SetValue: one user edit (through EditCore when the input has a session), input and change; the controlled value follows
console.log("perform setValue " + semantics.perform(field, "setValue", { value: "张三" }));
app.frame();
app.frame();
console.log("name " + JSON.stringify(name.value));
parity("after setValue");

console.log("-- scroll: a transform on the container");
const before = semantics.platformTree(true);
app.injectEvent(22, 0, 0, list, 10);
for (let i = 0; i < 6; i++) app.frame();
console.log("scrollTop " + scrollTop(list));
const after = semantics.platformTree(true);
const pick = (s: string, what: string): string => s.split("\n").filter((l) => l.indexOf(what) >= 0).join(" | ");
console.log("container before " + pick(before, "ScrollView"));
console.log("container after  " + pick(after, "ScrollView"));
console.log("row 7 before " + pick(before, "第 7 行"));
console.log("row 7 after  " + pick(after, "第 7 行"));
console.log("perform scrollIntoView " + semantics.perform(row7, "scrollIntoView"));
for (let i = 0; i < 6; i++) app.frame();
console.log("scrollTop " + scrollTop(list));
parity("after scroll");
focus(save);
app.frame();
console.log(pick(semantics.platformTree(false), "focused"));
app.stop();
}
main();
