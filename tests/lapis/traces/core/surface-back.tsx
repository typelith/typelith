import { Input, View, type Element, type InputElement } from "@lapisui/core";
import { bindBack } from "@lapisui/core/bridge";
import { renderNativeTest } from "@lapisui/core/native-test";

let root: Element, nested: Element, dialog: Element, field: InputElement;
const app = renderNativeTest(() =>
  <View ref={el => root = el}>
    <View ref={el => nested = el}><Input ref={el => field = el}/></View>
    <View ref={el => dialog = el}/>
  </View>, {width:300, height:200});
app.frame();
field!.focus();
const tab = bindBack(root!, "tab", e => console.log("tab", e.kind));
const child = bindBack(nested!, "nested", e => console.log("child", e.kind, e.progress, e.edge), true);
const layer = bindBack(dialog!, "overlay", e => console.log("dialog", e.kind));
app.ime.compose("ni");
function checkValue(expected: string): void {
  if (field.value !== expected) throw new Error("unexpected IME text " + field.value);
}
checkValue("ni");
function send(kind: number): void {
  app.injectEvent(kind, kind === 25 ? 0.5 : 0, 0, 0, 1);
  app.frame();
}
send(28);
checkValue("");
send(28);
layer();
send(24); send(25); send(26);
send(24); send(27);
child();
send(28);
tab();
send(28);
app.stop();
