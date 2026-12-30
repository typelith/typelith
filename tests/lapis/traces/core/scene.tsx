import { Scroll, View, Text } from "@lapisui/core";
import { Button } from "@lapisui/primitives/button";
import { signal } from "@lapisui/core/signals";
import { nativeNode } from "@lapisui/core/native";
//
// Scene building and frame loop: run mounts a button + list UI, the script injects clicks, hover and wheel and prints each frame's transaction
// (Node uses the same scene building and compositor thread: commands and framebuffer checksums are identical). The transaction content is also asserted for several changes:
// insert (entrance), remove (exit), move (position transition), style change (opacity transition, hover color), text change (only glyphs sent), hit testing after scrolling.
import { For } from "@lapisui/core";
import { renderNativeTest, traceNodeCalls, nodeX, nodeY, nodeW, nodeH, parentOf, firstChildOf, nextSiblingOf, isValid, type TxRecord } from "@lapisui/core/native-test";
class Item {
    readonly title;
    readonly done = signal(false);
    row = 0;
    del = 0;
    label = 0;
    constructor(readonly id: number, title: string) {
        this.title = signal(title);
    }
}
let nextId = 1;
const items = signal<readonly Item[]>([new Item(nextId++, "milk"), new Item(nextId++, "eggs"), new Item(nextId++, "bread")]);
const added = signal(0);
let addBtn = 0;
let list = 0;
function Row(props: {
    item: Item;
}) {
    const it = props.item;
    return (<View ref={(n) => (it.row = nativeNode(n))} class={["flex flex-row items-center gap-2 px-2 h-8 shrink-0 rounded bg-gray-100 transition", it.done.value && "opacity-50"]}>
      <Text ref={(n) => (it.label = nativeNode(n))} class="grow">{it.title.value}</Text>
      <Button ref={(n) => (it.del = nativeNode(n))} onClick={() => (items.value = items.value.filter((x) => x !== it))} class="px-2 rounded bg-red-500 text-white hover:bg-red-600">
        x
      </Button>
    </View>);
}
function App() {
    return (<View class="flex flex-col gap-2 p-3 w-full h-full bg-slate-100">
      <View class="flex flex-row gap-2">
        <Button ref={(n) => (addBtn = nativeNode(n))} onClick={() => {
            (added.value = added.value + 1);
            (items.value = [...items.value, new Item(nextId++, "item " + nextId)]);
        }} class="px-3 h-8 rounded-md bg-blue-500 text-white font-bold hover:bg-blue-600 transition-colors">
          {"Add (" + added.value + ")"}
        </Button>
      </View>
      <Scroll ref={(n) => (list = nativeNode(n))} class="flex flex-col gap-1 p-1 h-32 overflow-y-auto rounded-lg bg-white border shadow-sm">
        <For each={items.value}>{(it) => <Row item={it}/>}</For>
      </Scroll>
    </View>);
}
traceNodeCalls(true);
const app = renderNativeTest(App, { width: 240, height: 200, checksum: true });
// print the framebuffer checksum after each frame (Node uses the same compositor thread, so pixels are part of the comparison and of .expected)
function sum(): void {
    console.log("checksum " + app.checksum());
}
app.traceTransactions(true);
function check(name: string, ok: boolean): void {
    console.log((ok ? "ok " : "FAIL ") + name);
}
function has(op: string, node: number): boolean {
    const g = app.groupOf(node);
    for (const r of app.lastTransaction())
        if (r.op === op && r.id === g)
            return true;
    return false;
}
function recs(op: string, node: number): TxRecord[] {
    const g = app.groupOf(node);
    return app.lastTransaction().filter((r) => r.op === op && r.id === g);
}
// the node's position in the window (logical layout minus the scroll of ancestor scroll containers)
function absX(n: number): number {
    let x = 0;
    for (let a = n; a !== 0; a = parentOf(a))
        x += nodeX(a);
    return x;
}
function absY(n: number): number {
    let y = 0;
    for (let a = n; a !== 0; a = parentOf(a)) {
        y += nodeY(a);
        if (a === list)
            y -= app.scrollY(list);
    }
    if (n === list)
        y += app.scrollY(list);
    return y;
}
function center(n: number): [
    number,
    number
] {
    return [absX(n) + nodeW(n) / 2, absY(n) + nodeH(n) / 2];
}
console.log("-- mount");
app.frame();
sum();
check("root group", app.lastTransaction()[0]!.op === "create" && has("root", app.root));
check("every row has a box and a paint", items.value.every((it) => has("box", it.row) && has("paint", it.row)));
check("scroll container", has("scroll", list));
console.log("-- click Add (insert, enter animation, text change)");
const [ax, ay] = center(addBtn);
app.click(ax, ay);
app.frame();
sum();
const fresh = items.value[3]!;
check("new row created and inserted", has("create", fresh.row) && has("insert", fresh.row));
const enter = recs("box", fresh.row);
check("enter: two boxes, transparent then fading in", enter.length === 2 && enter[0]!.v[4]! === 0 && enter[1]!.v[4]! === 1 && enter[1]!.v[6]! === 1);
check("hover colour on the Add button", recs("paint", addBtn).length === 1);
app.advance(200);
sum();
console.log("-- rename (text only)");
(items.value[0]!.title.value = "oat milk");
app.frame();
sum();
check("only glyphs for the label", app.lastTransaction().length === 1 && app.lastTransaction()[0]!.op === "glyphs");
console.log("-- done (style: opacity transition)");
(items.value[1]!.done.value = true);
app.frame();
sum();
const fade = recs("box", items.value[1]!.row);
check("opacity 0.5 with a curve", fade.length === 1 && fade[0]!.v[4]! === 0.5 && fade[0]!.v[6]! === 1);
app.advance(200);
sum();
console.log("-- move last to front (position transition)");
const all = items.value;
(items.value = [all[3]!, all[0]!, all[1]!, all[2]!]);
app.frame();
sum();
// For ranges also contain hidden structural markers. Check visible row order and
// every moved row's successor after skipping those markers.
const want = items.value.map((it) => it.row);
const order: number[] = [];
for (let child = firstChildOf(list); child; child = nextSiblingOf(child)) {
    if (want.indexOf(child) >= 0) order.push(child);
}
const inserts = app.lastTransaction().filter((r) => r.op === "insert");
check("inserts put every displaced row before its new successor", order.length === want.length &&
    order.every((node, index) => node === want[index]) && inserts.length > 0 &&
    inserts.every((r) => r.v[0] === app.groupOf(list)));
check("every row slides (curve, position not frozen)", all.every((it) => {
    const b = recs("box", it.row);
    return b.length === 1 && b[0]!.v[6]! === 1 && (b[0]!.v[5]! & 4) === 0;
}));
app.advance(200);
sum();
console.log("-- delete a row by clicking its x (exit animation)");
const victim = items.value[2]!;
const vg = app.groupOf(victim.row);
const [dx, dy] = center(victim.del);
app.click(dx, dy);
app.frame();
sum();
const gone = app.lastTransaction().filter((r) => r.op === "remove" && r.id === vg);
check("removed with fade-out exit", gone.length === 1 && gone[0]!.v[0]! === 0 && gone[0]!.v[4]! === 1 && !isValid(victim.row));
check("list is 3 long", items.value.length === 3);
app.advance(300);
sum();
console.log("-- fill the list, scroll, click under the scroll offset");
for (let k = 0; k < 4; k++)
    app.click(ax, ay);
app.advance(200);
sum();
app.move(120, 120);
app.wheel(0, 60);
app.advance(200);
sum();
console.log("scrollY " + app.scrollY(list));
const target = items.value[4]!;
const [tx, ty] = center(target.del);
console.log("click at " + tx + " " + ty);
app.click(tx, ty);
app.frame();
sum();
check("the row under the pointer after scrolling was removed", !isValid(target.row) && items.value.indexOf(target) < 0);
app.advance(300);
sum();
app.stop();
console.log("done " + items.value.length);
