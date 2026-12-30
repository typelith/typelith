import { View, Text } from "@lapisui/core";
import { Button } from "@lapisui/primitives/button";
import { signal, defer, batch } from "@lapisui/core/signals";
import { nativeNode } from "@lapisui/core/native";
// <For by> identifies rows by item id: append, delete (the row's onCleanup runs before the node is removed), move, reverse;
// holes in a row subscribe to the signals of the item the row captured (item.title, item.done) and to the index accessor; opacity-50 in the class array toggles with item.done.
// The order of text updates caused by one write follows the signals' subscriber order; moves follow the
// longest increasing subsequence.
import { For } from "@lapisui/core";
import { renderNativeTest, traceNodeCalls, dispatch, firstChildOf, nextSiblingOf, kindOf, textOf } from "@lapisui/core/native-test";
traceNodeCalls(true);
class Todo {
    readonly title;
    readonly done = signal(false);
    constructor(readonly id: number, title: string) {
        this.title = signal(title);
    }
}
const buttons: number[] = [];
// the tree in the node table (native and Node must agree)
function dump(n: number, indent: string): void {
    const k = kindOf(n);
    console.log(indent + (k === 4 ? JSON.stringify(textOf(n)) : `<${k}> ${n}`));
    for (let c = firstChildOf(n); c !== 0; c = nextSiblingOf(c))
        dump(c, indent + "  ");
}
function Row(props: {
    todo: Todo;
    index: import("@lapisui/core/signals").ReadonlySignal<number>;
}) {
    const t = props.todo;
    defer(() => console.log("row cleanup " + t.id));
    return (<View class={["flex-row", t.done.value && "opacity-50"]}>
      <Text>
        {props.index.value + 1}. {t.title.value}
      </Text>
      <Button ref={(b) => buttons.push(nativeNode(b))} onClick={() => (t.done.value = !t.done.value)}>
        x
      </Button>
    </View>);
}
const a = new Todo(1, "milk");
const b = new Todo(2, "eggs");
const c = new Todo(3, "bread");
const d = new Todo(4, "tea");
const list = signal<readonly Todo[]>([a, b, c]);
const renderedApp = renderNativeTest(() => (<View class="flex flex-col">
    <Text>todos</Text>
    <For each={list.value} by={todo => todo.id}>{(todo, i) => <Row todo={todo.value} index={i}/>}</For>
    <Text>end</Text>
  </View>));
console.log("-- append");
(list.value = [a, b, c, d]);
console.log("-- remove b");
(list.value = [a, c, d]);
console.log("-- move d to front");
(list.value = [d, a, c]);
console.log("-- reverse");
(list.value = [c, a, d]);
dump(renderedApp.root, "");
console.log("-- toggle and rename");
dispatch(buttons[0]!, 0);
batch(() => {
    (c.title.value = "rye bread");
    (c.done.value = true);
});
dump(renderedApp.root, "");
console.log("-- clear");
(list.value = []);
console.log("-- refill");
(list.value = [b]);
(b.title.value = "brown eggs");
(a.title.value = "oat milk");
// the row is gone: no update
