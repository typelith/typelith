import { Text, View } from "@lapisui/core";
import { signal, effect } from "@lapisui/core/signals";
import { renderNativeTest, traceNodeCalls } from "@lapisui/core/native-test";
traceNodeCalls(true);
type MaybeAccessor<T> = T | (() => T);
function read<T>(v: MaybeAccessor<T>): T {
    return typeof v === "function" ? (v as () => T)() : v;
}
const n = signal(1);
const m = signal(10);
const total = signal(0);
const name = signal("a");
// a signal whose value is a function: set passes the function directly
const f = signal<() => number>(() => 7);
function Label(props: {
    title: MaybeAccessor<string>;
    n: MaybeAccessor<number>;
}) {
    return <Text>{read(props.title)}: {read(props.n)}</Text>;
}
function Twice(props: {
    v: MaybeAccessor<number>;
}) {
    return <Text>twice {read(props.v) * 2}</Text>;
}
// signals read inside an updater function are sources of the effect
effect(() => (total.value = ((t) => t + m.value)(total.peek())));
renderNativeTest(() => (<View>
    <Text>n {n.value} total {total.value} f {f.value()}</Text>
    <Label title="固定文字" n={() => n.value}/>
    <Label title={() => name.value} n={3}/>
    <Twice v={() => m.value}/>
    <Twice v={5}/>
  </View>));
console.log("-- updater");
(n.value = ((c) => c + 1)(n.peek()));
(n.value = ((c) => c * 10)(n.peek()));
console.log("-- updater that reads a signal (effect)");
(m.value = 11);
(m.value = ((x) => x + 1)(m.peek()));
console.log("-- constant props do not subscribe; accessor props do");
(name.value = "b");
(name.value = ((s) => s + "c")(name.peek()));
console.log("-- function-typed signal");
const g = (): number => 8;
(f.value = g);
console.log("-- same value: nothing");
(n.value = ((c) => c)(n.peek()));
