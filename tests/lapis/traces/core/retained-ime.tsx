import { Input, Scroll, View, type Element, type InputElement, type ScrollElement } from "@lapisui/core";
import { RetainedSlot } from "@lapisui/core/bridge";
import { NativeElement, nativeNode } from "@lapisui/core/native";
import { renderNativeTest, activeElement, nextSiblingOf, parentOf } from "@lapisui/core/native-test";

let target: Element, anchor: Element, page: ScrollElement, field: InputElement;
const app = renderNativeTest(() =>
  <View class="flex flex-row w-full h-full">
    <View class="w-48 h-full">
      <Scroll ref={el => page = el} class="h-40 w-48 overflow-y-auto">
        <View class="h-16 shrink-0"/>
        <Input ref={el => field = el} class="h-10 shrink-0"/>
        <View class="h-96 shrink-0"/>
      </Scroll>
    </View>
    <View ref={el => target = el} class="w-48 h-full">
      <View ref={el => anchor = el} class="h-4"/>
    </View>
  </View>, {width:480, height:300});
app.frame();
const slot = new RetainedSlot(page!);
field!.focus();
app.frame();
page!.scrollTo(0, 36);
app.ime.compose("n").compose("ni", 1, 2);
app.frame();
const handle = nativeNode(page!), input = nativeNode(field!);
function session() {
  if (!(field instanceof NativeElement)) throw new Error("native field required");
  const s = field.host.editField(input)?.session;
  if (!s) throw new Error("lost EditSessionId");
  return s;
}
const initial = session();
const sid = initial.sid, rev = initial.rev, top = page!.scrollTop;
function verify(): void {
  const s = session();
  if (sid <= 0 || s.sid !== sid || s.rev !== rev || s.text !== "ni" ||
      s.markedStart !== 0 || s.markedEnd !== 2 || s.anchor !== 1 || s.focus !== 2 ||
      activeElement() !== input || nativeNode(page) !== handle || top !== 36 || page.scrollTop !== top)
    throw new Error("retained composition changed");
}
verify();
slot.relocate(target!, anchor!);
verify();
app.frame();
verify();
if (parentOf(handle) !== nativeNode(target!) || nextSiblingOf(handle) !== nativeNode(anchor!))
  throw new Error("wrong final topology");
app.ime.commit("你");
app.frame();
if (field!.value !== "你" || session().sid !== sid || session().composing) throw new Error("commit failed");
app.dispose();
console.log("retained pinyin OK");
