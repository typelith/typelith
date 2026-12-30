import type { InputElement } from "@lapisui/core";
import { View, Text, Input, Window } from "@lapisui/core";
import { Button } from "@lapisui/primitives/button";
import { nativeNode } from "@lapisui/core/native";
import { renderNativeTest, focus, blur, screenX, screenY, nodeW, firstChildOf, getSelection, Modifier } from "@lapisui/core/native-test";
// Text selection on the native headless host (reference renderer): caret, selection and composition underline are compositor layers (EditLayer, not positioned nodes; the field's subtree is still
// field → wrapper → text); a single-line input scrolls horizontally to keep the caret visible; static text selection is on by default (select-* is a record field: none unselectable, all selects the whole block on click,
// the UA default of buttons is none), selections may cross blocks and copying across paragraphs yields newlines; window.getSelection() returns a DOM Selection in element form; caret-* colors the caret.
let long: InputElement | null = null;
let colored: InputElement | null = null;
let first = 0;
let second = 0;
let skipped = 0;
let whole = 0;
let button = 0;
let probe = false;
/** reads Window.getSelection() when a drag selection ends (pointerup on second); the event carries the render root. */
function report(): void {
    if (!probe) return;
    const w = Window.getSelection();
    if (w === null) { console.log("Window.getSelection null"); return; }
    console.log("Window.getSelection " + w.rangeCount + " " + w.anchorOffset + "," + w.focusOffset + " " + JSON.stringify(w.toString()) + " element " + (w.anchorNode !== null) + " collapsed " + w.isCollapsed);
}
function App() {
    return (<View class="flex flex-col gap-2 p-2 w-full h-full bg-white">
      <Input ref={(n) => (long = n as InputElement)} class="w-24 h-8 px-1 border" defaultValue="abcdefghijklmnopqrstuvwxyz"/>
      <Input ref={(n) => (colored = n as InputElement)} class="w-24 h-8 px-1 border caret-red-500" defaultValue="red"/>
      <Text ref={(n) => (first = nativeNode(n))}>First block</Text>
      <Text ref={(n) => (skipped = nativeNode(n))} class="select-none">Not selectable</Text>
      <Text ref={(n) => (second = nativeNode(n))} onPointerUp={report}>Second block</Text>
      <View class="select-all"><Text ref={(n) => (whole = nativeNode(n))}>All at once</Text></View>
      <Button ref={(n) => (button = nativeNode(n))} class="h-8 px-2 border">Press</Button>
    </View>);
}
const app = renderNativeTest(App, { width: 240, height: 320, checksum: true });
app.frame();
function node(el: InputElement | null): number {
    return nativeNode(el!);
}
/** offset of the input's text from the input's left edge (the wrapper moves with horizontal scrolling). */
function scroll(el: InputElement | null): number {
    return Math.round(screenX(firstChildOf(node(el))) - screenX(node(el)));
}

console.log("-- single-line field scrolls to keep the caret visible");
console.log("before focus: offset " + scroll(long) + " width " + nodeW(node(long)));
focus(node(long));
app.press("End");
app.frame();
app.frame();
console.log("End: offset " + scroll(long) + " (negative: the text moved left)");
console.log("checksum scrolled " + app.checksum());
app.press("Home");
app.frame();
app.frame();
console.log("Home: offset " + scroll(long));
app.press("End");
app.type("!");
app.frame();
app.frame();
console.log("typed at the end: offset " + scroll(long) + " value " + JSON.stringify(long!.value));
blur(node(long));
app.frame();
app.frame();
console.log("blurred: offset " + scroll(long));

console.log("-- caret-red-500 colours the caret (compositor layer; checksum differs from the default caret)");
focus(node(colored));
app.press("End");
app.frame();
console.log("checksum red caret " + app.checksum());
blur(node(colored));
app.frame();

console.log("-- static selection is on by default; it crosses blocks and skips select-none");
const y1 = screenY(first) + 8, y2 = screenY(second) + 8;
probe = true;
app.pointerDown(screenX(first) + app.textWidth("First ") + 0.5, y1);
app.move(screenX(second) + app.textWidth("Second") + 0.5, y2);
app.pointerUp(screenX(second) + app.textWidth("Second") + 0.5, y2);
probe = false;
app.frame();
const s = getSelection();
console.log("selection " + JSON.stringify(s.toString()) + " anchor " + (s.anchorNode === firstChildOf(first)) + " focus " + (s.focusNode === firstChildOf(second)));
console.log("checksum cross-block " + app.checksum());
app.press("c", Modifier.Meta);
console.log("clipboard " + JSON.stringify(app.ime.clipboard()));
app.frame(600);
console.log("-- select-none text is not an endpoint; a button is not selectable; select-all selects the block on a click");
app.click(screenX(skipped) + 4, screenY(skipped) + 8);
console.log("on select-none: rangeCount " + getSelection().rangeCount);
app.click(screenX(button) + 10, screenY(button) + 10);
console.log("on the button: rangeCount " + getSelection().rangeCount);
app.click(screenX(whole) + app.textWidth("All") + 0.5, screenY(whole) + 8);
console.log("select-all: " + JSON.stringify(getSelection().toString()));
app.frame();
console.log("checksum end " + app.checksum());
app.stop();
console.log("done");
