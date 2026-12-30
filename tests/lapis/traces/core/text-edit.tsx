import type { Event, InputEvent, CompositionEvent, InputElement } from "@lapisui/core";
import { View, Text, Input, TextArea } from "@lapisui/core";
import { signal } from "@lapisui/core/signals";
import { charset } from "@lapisui/core/input";
import { nativeNode } from "@lapisui/core/native";
import { renderNativeTest, focus, blur, activeElement, screenX, screenY, firstChildOf, getSelection, Modifier } from "@lapisui/core/native-test";
// <Input> / <TextArea> are built on EditCore; in the headless runtime a virtual platform plays T0.
// IME composition (pinyin, Japanese conversion, Korean), event order (compositionstart → (beforeinput → compositionupdate → input)* → compositionend),
// controlled value reconciliation and rebase (version conflicts made by delay), filter rules (skipped while composing, applied on commit), uncontrolled (defaultValue), click positioning / drag selection / double-click word selection,
// deletion by grapheme cluster, up and down lines, clipboard and undo, password fields. Caret, selection and composition underline are drawn by the reference renderer and covered by the checksums.
let plain: InputElement | null = null;
let shout: InputElement | null = null;
let code: InputElement | null = null;
let free: InputElement | null = null;
let area: InputElement | null = null;
let secret: InputElement | null = null;
let label = 0;
let ctl: InputElement | null = null;
let line: InputElement | null = null;
const ctlValue = signal("");
const readOnly = signal(false);
const disabled = signal(false);
const reject = signal(false);
const lineValue = signal("");
let ctlInputs = 0;
const upper = signal("");
let quiet = false;
function tag(e: Event): string {
    const t = e.currentTarget;
    return t === plain ? "plain" : t === shout ? "shout" : t === code ? "code" : t === free ? "free" : t === area ? "area" : t === secret ? "secret" : t === line ? "line" : t === ctl ? "ctl" : "?";
}
function show(s: string | null): string {
    return s === null ? "null" : JSON.stringify(s);
}
function onBefore(e: InputEvent): void {
    if (quiet) return;
    const r = e.getTargetRanges();
    const range = r.length > 0 ? " [" + r[0]!.startOffset + "," + r[0]!.endOffset + ")" : "";
    console.log("  " + tag(e) + " beforeinput " + e.inputType + " " + show(e.data) + (e.isComposing ? " composing" : "") + range + " cancelable " + e.cancelable);
}
function onInput(e: InputEvent<InputElement>): void {
    if (quiet) return;
    console.log("  " + tag(e) + " input " + e.inputType + " " + show(e.data) + (e.isComposing ? " composing" : "") + " value " + JSON.stringify(e.currentTarget.value));
}
function onComp(e: CompositionEvent): void {
    if (quiet) return;
    console.log("  " + tag(e) + " " + e.type + " " + JSON.stringify(e.data));
}
function onSel(e: Event<InputElement>): void {
    if (quiet) return;
    const t = e.currentTarget;
    console.log("  " + tag(e) + " selectionchange " + t.selectionStart + "," + t.selectionEnd + " " + t.selectionDirection);
}
function onChange(e: Event<InputElement>): void {
    console.log("  " + tag(e) + " change " + JSON.stringify(e.currentTarget.value));
}
function onClip(e: Event): void {
    console.log("  " + tag(e) + " " + e.type);
}
function App() {
    return (<View class="flex flex-col gap-2 p-2 w-full h-full bg-white">
      <Input ref={(n) => (plain = n as InputElement)} class="w-48 h-8 px-1 border" onBeforeInput={onBefore} onInput={onInput} onCompositionStart={onComp} onCompositionUpdate={onComp} onCompositionEnd={onComp} onSelectionChange={onSel} onChange={onChange} onCopy={onClip} onCut={onClip} onPaste={onClip}/>
      <Input ref={(n) => (shout = n as InputElement)} class="w-48 h-8 px-1 border" value={upper.value} onInput={(e) => {
            onInput(e);
            upper.value = e.currentTarget.value.toUpperCase();
        }}/>
      <Input ref={(n) => (code = n as InputElement)} class="w-48 h-8 px-1 border" maxLength={6} inputMode="numeric" autoComplete="one-time-code" filter={[charset("digits")]} onInput={onInput} onCompositionEnd={onComp}/>
      <Input ref={(n) => (free = n as InputElement)} class="w-48 h-8 px-1 border" defaultValue="hello" onInput={onInput}/>
      <TextArea ref={(n) => (area = n as InputElement)} class="w-48 h-20 px-1 border" onInput={onInput} onPaste={onClip}/>
      <Input ref={(n) => (secret = n as InputElement)} class="w-48 h-8 px-1 border" type="password" defaultValue="pw" onCopy={onClip}/>
      <Text ref={(n) => (label = nativeNode(n))}>The quick brown fox</Text>
      <View class="flex flex-col gap-1" onKeyDown={(e) => {
            if (e.key === "x")
                e.preventDefault();
        }}>
        <Input ref={(n) => (ctl = n as InputElement)} class="w-48 h-8 px-1 border" value={ctlValue.value} readOnly={readOnly.value} disabled={disabled.value} maxLength={3} onInput={(e) => {
            ctlInputs++;
            if (!reject.value)
                ctlValue.value = e.currentTarget.value;
        }}/>
        <Input ref={(n) => (line = n as InputElement)} class="w-48 h-8 px-1 border" value={lineValue.value} onInput={(e) => (lineValue.value = e.currentTarget.value)} onChange={onChange}/>
      </View>
    </View>);
}
const app = renderNativeTest(App, { width: 240, height: 480, checksum: true });
app.frame();
function state(name: string, el: InputElement | null): void {
    const e = el!;
    console.log(name + " value " + JSON.stringify(e.value) + " sel " + e.selectionStart + "," + e.selectionEnd + " " + e.selectionDirection);
}
function node(el: InputElement | null): number {
    return nativeNode(el!);
}
/** the point after the n-th character in the field (window coordinates): the wrapper's top-left plus the width of the first n characters. */
function at(el: InputElement | null, prefix: string, line: number): number[] {
    const w = firstChildOf(node(el));
    return [screenX(w) + app.textWidth(prefix) + 0.5, screenY(w) + 4 + line * 24];
}
function check(name: string, ok: boolean): void {
    console.log((ok ? "ok " : "FAIL ") + name);
}

console.log("-- uncontrolled defaultValue and password before focus");
state("free", free);
state("secret", secret);

console.log("-- pinyin: n → ni → 你, then 好 (insertText replaces the whole composition)");
focus(node(plain));
app.frame();
app.ime.compose("n").compose("ni").commit("你");
app.frame();
console.log("checksum " + app.checksum());
app.ime.compose("hao");
app.frame();
console.log("checksum composing " + app.checksum());
app.ime.commit("好");
state("plain", plain);

console.log("-- japanese: かんじ → 漢字 (whole marked range selected), then a duplicate unmarkText (#149379)");
quiet = true;
for (const s of ["k", "か", "かn", "かん", "かんj", "かんじ"]) app.ime.compose(s);
quiet = false;
app.ime.compose("漢字", 0, 2).commit("漢字").unmark();
state("plain", plain);

console.log("-- korean: 한 then ㄱ; ArrowLeft commits before moving (#98590)");
quiet = true;
app.ime.compose("ㅎ").compose("하").compose("한").commit("한").compose("ㄱ");
quiet = false;
app.press("ArrowLeft");
state("plain", plain);
app.ime.cancel();

console.log("-- escape cancels a composition and restores the replaced selection");
plain!.setSelectionRange(0, 2);
app.ime.compose("x");
state("plain", plain);
app.ime.cancel();
state("plain", plain);

console.log("-- undo / redo (Cmd+Z), grapheme deletion of an emoji with a skin tone");
quiet = true;
app.press("End");
app.press("z", Modifier.Meta);
quiet = false;
state("plain", plain);
app.press("z", Modifier.Meta | Modifier.Shift);
state("plain", plain);
app.ime.commit("👍🏽");
app.press("Backspace");
state("plain", plain);

console.log("-- clicks: caret placement, Shift+click extends, double-click selects a word, drag selects");
quiet = true;
plain!.value = "hello world";
quiet = false;
app.frame();
let p = at(plain, "hel", 0);
app.click(p[0]!, p[1]!);
app.frame();
state("plain", plain);
app.frame(600);
p = at(plain, "hello wo", 0);
app.key(true, "Shift");
app.click(p[0]!, p[1]!);
app.key(false, "Shift");
state("plain", plain);
app.frame(600);
p = at(plain, "hello wor", 0);
app.dblClick(p[0]!, p[1]!);
state("plain", plain);
app.frame(600);
const a = at(plain, "h", 0), b = at(plain, "hell", 0);
app.pointerDown(a[0]!, a[1]!);
app.move(b[0]!, b[1]!);
app.pointerUp(b[0]!, b[1]!);
app.frame();
state("plain", plain);
console.log("checksum selection " + app.checksum());

app.frame(600);
p = at(plain, "hel", 0);
app.click(p[0]!, p[1]!);
app.click(p[0]!, p[1]!);
app.click(p[0]!, p[1]!);
state("plain (triple click)", plain);
app.press("ArrowRight");
app.press("ArrowLeft", Modifier.Alt);
app.press("ArrowLeft", Modifier.Alt | Modifier.Shift);
state("plain (word moves)", plain);
app.frame(600);
app.pointerDown(a[0]!, a[1]!);
app.move(b[0]!, b[1]!);
app.pointerUp(b[0]!, b[1]!);
app.frame();
console.log("-- clipboard: Cmd+C, Cmd+X, Cmd+V");
app.press("c", Modifier.Meta);
console.log("clipboard " + JSON.stringify(app.ime.clipboard()));
app.press("x", Modifier.Meta);
state("plain", plain);
app.press("End");
app.press("v", Modifier.Meta);
state("plain", plain);
blur(node(plain));
app.frame();

console.log("-- controlled uppercase: echoes are rewrites (no input event), user keys are never lost");
focus(node(shout));
app.type("ab");
state("shout", shout);
console.log("-- the same with one frame of latency each way (§5.4 example 1)");
app.ime.latency(1, 1);
app.type("cd");
state("shout", shout);
for (let i = 0; i < 8 && app.ime.busy(); i++) app.frame();
state("shout", shout);
check("converged to the uppercase value", shout!.value === "ABCD" && upper.value === "ABCD");
app.ime.latency(0, 0);
blur(node(shout));

console.log("-- filters: digits with fullwidth IME input, maxLength 6; the composition is not filtered");
focus(node(code));
app.ime.compose("１２ａ");
state("code", code);
app.ime.commit("１２ａ");
app.type("x34567");
state("code", code);
blur(node(code));

console.log("-- uncontrolled: typing keeps the value; setRangeText");
focus(node(free));
app.press("End");
app.type(" world");
free!.setRangeText("HELLO", 0, 5, "select");
state("free", free);
blur(node(free));

console.log("-- textarea: Enter inserts a line break, ArrowUp keeps the column, paste");
focus(node(area));
app.type("abcd");
app.press("Enter");
app.type("xy");
app.frame();
app.press("ArrowUp");
state("area", area);
app.ime.setClipboard("P\nQ");
app.press("v", Modifier.Meta);
state("area", area);
app.frame();
console.log("checksum textarea " + app.checksum());
blur(node(area));

console.log("-- password: one dot per grapheme; not copyable");
focus(node(secret));
app.press("a", Modifier.Meta);
app.ime.setClipboard("unchanged");
app.press("c", Modifier.Meta);
console.log("clipboard " + JSON.stringify(app.ime.clipboard()));
blur(node(secret));
app.frame();
console.log("-- static text: drag selects within the paragraph, double-click a word, Cmd+C copies (E0: opt-in natively)");
app.textSelection(true);
const lx = screenX(label), ly = screenY(label) + 8;
app.pointerDown(lx + app.textWidth("The ") + 0.5, ly);
app.move(lx + app.textWidth("The quick b") + 0.5, ly);
app.pointerUp(lx + app.textWidth("The quick b") + 0.5, ly);
app.frame();
const s0 = getSelection();
console.log("selection " + s0.anchorOffset + "," + s0.focusOffset + " " + JSON.stringify(s0.toString()) + " collapsed " + s0.isCollapsed);
console.log("checksum static selection " + app.checksum());
app.press("c", Modifier.Meta);
console.log("clipboard " + JSON.stringify(app.ime.clipboard()));
app.frame(600);
app.dblClick(lx + app.textWidth("The quick bro") + 0.5, ly);
console.log("selection " + JSON.stringify(getSelection().toString()));
focus(node(plain));
console.log("focusing a field clears it: rangeCount " + getSelection().rangeCount);
blur(node(plain));
app.frame();
// editing cases against EditCore on the native headless host
console.log("-- controlled rejection, readOnly, disabled, maxLength 3, a bubbling keydown cancelled by an ancestor");
focus(node(ctl));
app.press("a");
app.press("x");
console.log("ctl " + JSON.stringify(ctlValue.value));
app.type("bcd");
console.log("ctl " + JSON.stringify(ctlValue.value) + " inputs " + ctlInputs);
app.press("a", Modifier.Meta);
state("ctl (select all)", ctl);
app.press("z");
console.log("ctl " + JSON.stringify(ctlValue.value));
readOnly.value = true;
app.frame();
app.press("q");
console.log("ctl readOnly " + JSON.stringify(ctlValue.value));
readOnly.value = false;
reject.value = true;
app.frame();
app.press("r");
console.log("ctl rejected " + JSON.stringify(ctlValue.value) + " element " + JSON.stringify(ctl!.value));
disabled.value = true;
app.frame();
focus(node(ctl));
console.log("ctl disabled: focused " + (activeElement() === node(ctl)));
console.log("-- single-line Enter commits (change) without inserting; Escape / F4 / Alt+q / Ctrl+q do not edit");
focus(node(line));
app.press("q");
app.press("Enter");
app.press("Escape");
app.press("F4");
app.press("q", Modifier.Alt);
app.press("q", Modifier.Ctrl);
state("line", line);
app.press("End");
app.press("ArrowLeft");
state("line", line);
line!.value = "";
app.frame();
state("line (value cleared)", line);
blur(node(line));
app.frame();
console.log("checksum end " + app.checksum());
app.stop();
console.log("done");
