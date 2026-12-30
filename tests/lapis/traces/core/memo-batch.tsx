import { View, Text } from "@lapisui/core";
import { signal, computed, effect, batch, defer, untracked } from "@lapisui/core/signals";
// computed chains (not propagated when the value is unchanged), a diamond dependency computed once, batch merging several writes, defer running before an effect reruns,
// writing a signal in an effect, scope.dispose unsubscribing, untracked not subscribing.
// computed is lazy (evaluated on first read); an effect runs immediately on creation and writing a signal flushes synchronously,
// so the output order shows computed pulls and effect versus render order.
import { scope } from "@lapisui/core/signals";
import { renderNativeTest, traceNodeCalls } from "@lapisui/core/native-test";
traceNodeCalls(true);
const a = signal(1);
const b = signal(10);
const sum = computed(() => {
    console.log("compute sum");
    return a.value + b.value;
});
const parity = computed(() => {
    console.log("compute parity");
    return sum.value % 2 === 0 ? "even" : "odd";
});
const label = computed(() => {
    console.log("compute label");
    return `${parity.value}!`;
});
// diamond: left and right both depend on a, both depends on the two
const left = computed(() => a.value * 2);
const right = computed(() => a.value + 100);
const both = computed(() => {
    console.log("compute both");
    return left.value + right.value;
});
const log = signal(0);
effect(() => {
    console.log(`effect label=${label.value} both=${both.value}`);
    defer(() => console.log("effect cleanup"));
});
effect(() => {
    // write a signal: synchronous flush
    if (sum.value > 20)
        (log.value = untracked(() => log.value) + 1);
});
effect(() => console.log(`log=${log.value} (untracked a=${untracked(() => a.value)})`));
renderNativeTest(() => (<View>
    <Text>{label.value}</Text>
    <Text>{both.value}</Text>
  </View>));
console.log("-- a=3 (parity unchanged: label is not recomputed)");
(a.value = 3);
console.log("-- a=4");
(a.value = 4);
console.log("-- batch");
batch(() => {
    (a.value = 5);
    (b.value = 20);
    (a.value = 6);
    console.log("in batch, sum=" + sum.value);
});
console.log("-- same value");
(b.value = 20);
const owner = scope();
owner.run(() => {
    effect(() => console.log("root effect b=" + b.value));
    (b.value = 21);
    owner.dispose();
    (b.value = 22);
});
console.log("end");
