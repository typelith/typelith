import { View, Text } from "@lapisui/core";
import { signal, type Signal } from "@lapisui/core/signals";
import { renderNativeTest, traceNodeCalls } from "@lapisui/core/native-test";
traceNodeCalls(true);
const a = signal(1);
const b = signal(2);
const c = signal(3);
const d = signal(4);
const k = signal(0);
// read only: a plain array
const fixed: Signal<number>[] = [a, b];
// the slot gets replaced: put it in a signal
const slots = signal<readonly Signal<number>[]>([a, b]);
// passed to a function that "replaces the slot": the function returns a new array
const passed = signal<readonly Signal<number>[]>([a, b]);
function replaceFirst(xs: readonly Signal<number>[], x: Signal<number>): Signal<number>[] {
    return [x, ...xs.slice(1)];
}
const cols = signal<readonly Signal<number>[]>([a, b]);
const setters: readonly Signal<number>[] = [a, b, c, d];
renderNativeTest(() => (<View>
    <Text>fixed {fixed[1]!.value} {fixed[k.value]!.value}</Text>
    <Text>slots {slots.value[1]!.value} {slots.value[k.value]!.value}</Text>
    <Text>passed {passed.value[0]!.value}</Text>
    <Text>cols {cols.value[1]!.value} {cols.value[k.value]!.value} {cols.value[(k.value + 1) % 2]!.value}</Text>
  </View>));
console.log("-- set b");
(b.value = 20);
console.log("-- key 1");
(k.value = 1);
console.log("-- replace slots[1] with c, then write c (slots follows c)");
(slots.value = [slots.value[0]!, c]);
(c.value = 30);
console.log("-- write b (slots no longer reads b)");
(b.value = 21);
console.log("-- push d (slots), key 0");
(slots.value = [...slots.value, d]);
(k.value = 0);
console.log("-- replace passed[0] with d via a function, then write d");
(passed.value = replaceFirst(passed.value, d));
(d.value = 40);
console.log("-- replace cols[1] with c (updates at once)");
(cols.value = [a, c]);
(c.value = 31);
console.log("-- write b (cols no longer reads b)");
(b.value = 22);
console.log("-- replace both cols slots, key 1");
(cols.value = [d, a]);
(k.value = 1);
for (let i = 0; i < setters.length; i++)
    (setters[i]!.value = 100 + i);
