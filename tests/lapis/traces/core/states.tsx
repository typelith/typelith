import { effect } from "@lapisui/core/signals";
import { setAttribute } from "@lapisui/core/bridge";
import { View, a11y } from "@lapisui/core";
import { signal } from "@lapisui/core/signals";
import { nativeNode } from "@lapisui/core/native";
//
// States derived from other nodes: group-* / named group / peer-* / focus-within / checked / first / last / odd / even /
// empty, motion-reduce, and the commands compiled from static rotate / scale / translate and outline. Each frame prints the transaction and some effective style fields (native and Node
// match line by line).
import { For, Show } from "@lapisui/core";
import { renderNativeTest, styleField, nodeState2, setReducedMotion, focus, blur, screenX, screenY, nodeW, nodeH, type Node } from "@lapisui/core/native-test";
const checked = signal(false);
const items = signal<readonly number[]>([1, 2, 3]);
const extra = signal(false);
const tone = signal("a");
let card!: Node;
let inner!: Node;
let named!: Node;
let peer!: Node;
let label!: Node;
let before!: Node;
let field!: Node;
let input!: Node;
let list!: Node;
let spin!: Node;
let turned!: Node;
let dyn!: Node;
function App() {
    return (<View class="flex flex-col gap-2 p-2 w-full h-full">
      <View ref={el => (card = nativeNode(el))} class="group p-1 border flex flex-col">
        <View ref={el => (inner = nativeNode(el))} class="h-2 w-4 bg-gray-200 group-hover:w-8 group-hover:bg-blue-500 group-focus-within:h-4"/>
        <View class="group/row p-1">
          <View ref={el => (named = nativeNode(el))} class="opacity-50 group-hover/row:opacity-100 group-hover:bg-red-100"/>
        </View>
        <View ref={el => (dyn = nativeNode(el))} class={["h-1", tone.value === "a" ? "group-hover:w-6" : "group-hover:w-2 hover:w-3"]}/>
        <Show when={extra.value}>
          <View class="h-1 w-1 group-hover:w-5"/>
        </Show>
      </View>
      <View class="flex flex-row gap-1">
        <View ref={el => (before = nativeNode(el))} class="h-3 w-3 peer-checked:bg-green-500"/>
        <View ref={el => (peer = nativeNode(el))} use={el => { effect(() => setAttribute(el, "checked", checked.value ? "" : null)); }} class="peer h-3 w-3 border checked:bg-blue-500"/>
        <View ref={el => (label = nativeNode(el))} class="h-3 w-3 peer-checked:bg-green-500 peer-hover:border-2"/>
      </View>
      <View ref={el => (field = nativeNode(el))} class="flex flex-row h-6 border focus-within:ring-2 focus-within:border-blue-500">
        <View use={[a11y({ tabIndex: 0 })]} ref={el => (input = nativeNode(el))} class="w-8 outline-none focus-visible:outline-2 focus-visible:outline-offset-1 focus:outline-red-500"/>
      </View>
      <View ref={el => (list = nativeNode(el))} class="flex flex-col empty:h-2 empty:bg-gray-100">
        <For each={items.value}>{(k) => <View class="h-2 odd:bg-gray-50 even:bg-white first:mt-1 last:mb-1 only:h-4">{String(k)}</View>}</For>
      </View>
      <View class="flex flex-row gap-2">
        <View ref={el => (spin = nativeNode(el))} class="size-4 motion-safe:animate-spin motion-reduce:opacity-50"/>
        <View ref={el => (turned = nativeNode(el))} class="size-4 rotate-45 scale-90 translate-x-1 hover:scale-110 hover:-translate-y-1 transition-transform duration-200 outline outline-blue-500"/>
      </View>
    </View>);
}
const app = renderNativeTest(App, { width: 200, height: 220, checksum: true });
// print the framebuffer checksum after each frame (Node uses the same compositor thread, so pixels are part of the comparison and of .expected)
function sum(): void {
    console.log("checksum " + app.checksum());
}
app.traceTransactions(true);
function show(name: string, n: Node): void {
    // width, height, background, opacity, ring width, animation, outline width, second state word
    console.log(`  ${name}: w=${styleField(n, 6)} h=${styleField(n, 8)} bg=${styleField(n, 20)} op=${styleField(n, 26)} ring=${styleField(n, 64)} anim=${styleField(n, 68)} outline=${styleField(n, 76)} s2=${nodeState2(n)}`);
}
function at(n: Node): void {
    app.move(screenX(n) + nodeW(n) / 2, screenY(n) + nodeH(n) / 2);
}
console.log("-- mount");
app.frame();
sum();
show("inner", inner);
show("list", list);
console.log("-- hover the group");
at(inner);
app.frame();
sum();
show("inner", inner);
show("named", named);
show("dyn", dyn);
console.log("-- hover the named group");
at(named);
app.frame();
sum();
show("named", named);
console.log("-- insert into the hovered group");
(extra.value = true);
app.frame();
sum();
console.log("-- run-time class string switches");
(tone.value = "b");
app.frame();
sum();
show("dyn", dyn);
console.log("-- leave");
app.move(199, 219);
app.frame();
sum();
show("inner", inner);
console.log("-- peer checked");
(checked.value = true);
app.frame();
sum();
show("before", before);
show("label", label);
at(peer);
app.frame();
sum();
show("label", label);
(checked.value = false);
app.frame();
sum();
show("label", label);
console.log("-- focus-within (keyboard)");
focus(input);
app.frame();
sum();
show("field", field);
show("input", input);
show("card", card);
blur();
app.frame();
sum();
show("field", field);
console.log("-- structural");
(items.value = [0, 1, 2, 3]);
app.frame();
sum();
(items.value = [2]);
app.frame();
sum();
(items.value = []);
app.frame();
sum();
show("list", list);
(items.value = [5, 6]);
app.frame();
sum();
console.log("-- reduced motion");
setReducedMotion(true);
app.frame();
sum();
show("spin", spin);
setReducedMotion(false);
app.frame();
sum();
console.log("-- transforms");
at(turned);
app.frame();
sum();
show("turned", turned);
app.advance(250);
sum();
app.move(199, 219);
app.frame();
sum();
