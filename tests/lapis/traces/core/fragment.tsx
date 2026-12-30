import { Text, View, render, type Element } from "@lapisui/core";
import { nativeNode } from "@lapisui/core/native";
import { signal, defer, type Signal } from "@lapisui/core/signals";
// Fragments <>…</>: a fragment among element children is flattened into the parent; a fragment returned by a component, a Show branch (several children),
// a For row and the top level of mount are all "several sibling roots", handled one by one on insert, move and remove; an empty fragment inserts nothing. Dynamic text in a fragment is one text node as usual.
// When For reorders rows of two nodes, each is inserted before the first following node that does not move;
// the line-number texts update in that order.
import { Show, Else, For } from "@lapisui/core";
import { renderNativeTest, traceNodeCalls, firstChildOf, nextSiblingOf, kindOf, textOf } from "@lapisui/core/native-test";
traceNodeCalls(true);
function dump(n: number, depth: number): void {
    const pad = "  ".repeat(depth);
    const k = kindOf(n);
    if (k === 1)
        console.log(`${pad}view`);
    else if (k === 2)
        console.log(`${pad}text`);
    else if (k === 3)
        console.log(`${pad}button`);
    else
        console.log(`${pad}"${textOf(n)}"`);
    for (let c = firstChildOf(n); c !== 0; c = nextSiblingOf(c))
        dump(c, depth + 1);
}
function Pair(props: {
    a: string;
    b: Signal<number>;
}) {
    defer(() => console.log(`pair ${props.a} cleanup`));
    return (<>
      <Text>{props.a}</Text>
      <Text>b = {props.b.value}</Text>
    </>);
}
function Empty() {
    return <></>;
}
function One() {
    return <><Text>just one</Text></>;
}
const n = signal(1);
const open = signal(true);
const items = signal<readonly string[]>(["x", "y"]);
const wide = signal(false);
let root = 0;
let target!: Element;
renderNativeTest(() => (<>
  <View ref={el => root = nativeNode(el)}><View>
    <Text>head</Text>
    <>
      <Text>inline</Text>
      <>nested {n.value}</>
    </>
    <Pair a="p" b={n}/>
    <Empty />
    <One />
    {wide.value ? <><Text>w1</Text><Text>w2</Text></> : <Text>narrow</Text>}
    <Show when={open.value}>
      <Text>open 1</Text>
      <Pair a="in show" b={n}/>
      <Else><><Text>closed 1</Text><Text>closed 2</Text></></Else>
    </Show>
    <For each={items.value}>{(it, i) => <><Text>{it}</Text><Text>#{i.value}</Text></>}</For>
    <Text>tail</Text>
  </View></View>
  <View ref={el => target = el}/>
</>));
dump(root, 0);
console.log("-- n = 2");
(n.value = 2);
console.log("-- wide");
(wide.value = true);
dump(root, 0);
(wide.value = false);
console.log("-- close the Show");
(open.value = false);
dump(root, 0);
(open.value = true);
console.log("-- reorder the For rows (two nodes each)");
(items.value = ["y", "z", "x"]);
dump(root, 0);
(items.value = ["x"]);
(items.value = []);
dump(root, 0);
console.log("-- a fragment at the top of render");
const root2 = nativeNode(target);
const unmount = render(() => <><Text>r1</Text><Pair a="r" b={n}/></>, target);
dump(root2, 0);
(n.value = 3);
unmount.dispose();
dump(root2, 0);
console.log("done");
