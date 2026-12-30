import { Text, View } from "@lapisui/core";
import { signal, computed, batch, type Signal } from "@lapisui/core/signals";
import { renderNativeTest, traceNodeCalls } from "@lapisui/core/native-test";
traceNodeCalls(true);
const s0 = signal(10);
const s1 = signal(20);
const s2 = signal(30);
const values: readonly Signal<number>[] = [s0, s1, s2];
const sel = signal(0);
class Item {
    readonly done = signal(false);
    constructor(readonly name: string) { }
}
const x = new Item("x");
const y = new Item("y");
const z = new Item("z");
const items = signal<readonly Item[]>([x, y]);
const doneCount = computed(() => items.value.filter((it) => it.done.value).length);
const suffix = signal("!");
function Label(props: {
    fmt: (n: number) => string;
    n: Signal<number>;
}) {
    return <Text>{props.fmt(props.n.value)}</Text>;
}
renderNativeTest(() => (<View>
    <Text>fixed {values[1]!.value}</Text>
    <Text>selected {values[sel.value]!.value}</Text>
    <Text>next {values[(sel.value + 1) % 3]!.value}</Text>
    <Text>done {doneCount.value}</Text>
    <Label fmt={(n) => `${n}${suffix.value}`} n={sel}/>
  </View>));
console.log("-- set s1 (fixed, next)");
(values[1]!.value = 21);
console.log("-- select 2");
(sel.value = 2);
console.log("-- set s2 (selected), s1 (fixed only)");
(values[2]!.value = 31);
(values[1]!.value = 22);
console.log("-- set s0 (next)");
(values[0]!.value = 11);
console.log("-- items");
(x.done.value = true);
(z.done.value = true); // not in the set
(items.value = [x, y, z]);
(y.done.value = true);
batch(() => {
    (items.value = [z]);
    (x.done.value = false); // already not in the set
});
console.log("-- suffix (global fallback)");
(suffix.value = "?");
