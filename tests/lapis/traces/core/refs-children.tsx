import { View, Text } from "@lapisui/core";
import { Button } from "@lapisui/primitives/button";
import { signal } from "@lapisui/core/signals";
import { nativeNode } from "@lapisui/core/native";
// ref and children.
//   - `let el!: number; ref={el}`: transformed into an assignment (properties too); `ref={(n) => …}` is called; the node handle is the ref (focus(el) works).
//   - ref on a component is an ordinary property: the component declares `ref?: (n: import("@lapisui/core").Element) => void` and forwards it to an element (`ref={props.ref}` is a call, not an assignment); a component that does not declare it
//     receives nothing.
//   - children is a function returning child nodes (`children?: Child`), used as `{props.children}` in the component; undefined without children. Render props are passed as they are.
// children is a function evaluated inside the component, so the children are built after the component's own elements; a ref on a component must be forwarded by it.
//
import { For, type Child } from "@lapisui/core";
import { renderNativeTest, traceNodeCalls, focus, activeElement, firstChildOf, nextSiblingOf, kindOf, textOf } from "@lapisui/core/native-test";
traceNodeCalls(true);
function show(n: number): string {
    const k = kindOf(n);
    if (k === 1 || k === 2 || k === 3) {
        let s = k === 1 ? "view(" : k === 2 ? "text(" : "button(";
        let first = true;
        for (let c = firstChildOf(n); c !== 0; c = nextSiblingOf(c)) {
            s += (first ? "" : " ") + show(c);
            first = false;
        }
        return s + ")";
    }
    return `"${textOf(n)}"`;
}
function Card(props: {
    title: string;
    ref?: (n: import("@lapisui/core").Element) => void;
    children?: Child;
}) {
    return (<View ref={props.ref} class="p-2">
      <Text>{props.title}</Text>
      {props.children}
    </View>);
}
// ref declared: forwarded to the button inside
function Fancy(props: {
    ref?: (n: import("@lapisui/core").Element) => void;
    children?: Child;
}) {
    const kids = props.children;
    console.log(`fancy has children: ${kids !== undefined}`);
    return (<View>
      <Button ref={props.ref}>inner</Button>
      {kids}
    </View>);
}
function Pair(props: {
    ref?: (n: import("@lapisui/core").Element) => void;
}) {
    return <><Text ref={props.ref}>first</Text><Text>second</Text></>;
}
// render prop (the row is built in For, not tracked)
function List(props: {
    items: readonly string[];
    children: (item: string, i: number) => Child;
}) {
    return <View><For each={props.items}>{(s, i) => props.children(s, i.value)}</For></View>;
}
let a!: number;
const holder = { el: 0 };
let fancyBtn = 0;
let fancyFn = 0;
let pairRef = 0;
let cardRoot = 0;
const n = signal(1);
const renderedApp = renderNativeTest(() => (<View>
    <View ref={el => (a = nativeNode(el))}><Text>a</Text></View>
    <Text ref={el => (holder.el = nativeNode(el))}>h</Text>
    <Card title="c1" ref={(r) => (cardRoot = nativeNode(r))}>
      hello {n.value} <Button>b</Button>
    </Card>
    <Card title="c2"/>
    <Card title="c3"><Text>only</Text></Card>
    <Card title="c4">just text</Card>
    <Fancy ref={(r) => (fancyBtn = nativeNode(r))}>kid</Fancy>
    <Fancy ref={(r) => (fancyFn = nativeNode(r))}/>
    <Pair ref={(r) => (pairRef = nativeNode(r))}/>
    <List items={["p", "q"]}>{(s, i) => <Text>item {s} #{i}</Text>}</List>
    <For each={["x"]}>{(s) => <Card title={s}>row {s}</Card>}</For>
  </View>));
console.log(show(renderedApp.root));
console.log(`a: ${show(a)}`);
console.log(`holder.el: ${show(holder.el)}`);
console.log(`card root: ${show(cardRoot)}`);
console.log(`fancy button (assigned through the prop): ${show(fancyBtn)}`);
console.log(`fancy button (function ref): ${show(fancyFn)}`);
console.log(`fragment root ref: ${show(pairRef)}`);
console.log("-- dynamic text in a component's children");
(n.value = 2);
console.log(show(renderedApp.root));
console.log("-- refs are node handles: focus");
focus(fancyBtn);
console.log(`focused the fancy button: ${activeElement() === fancyBtn}`);
