import { Text, View, a11y } from "@lapisui/core";
import { Button as LapisButton } from "@lapisui/primitives/button";
import { signal, type Signal } from "@lapisui/core/signals";
import { nativeNode } from "@lapisui/core/native";
import { renderNativeTest, dispatch, traceNodeCalls, firstChildOf, nextSiblingOf, kindOf, textOf, getAttribute } from "@lapisui/core/native-test";
traceNodeCalls(true);
function dump(n: number, depth: number): void {
    const pad = "  ".repeat(depth);
    const k = kindOf(n);
    const attrs = ["aria-label", "data-state", "tabindex", "disabled", "role"].map((a) => (getAttribute(n, a) === null ? "" : ` ${a}=${getAttribute(n, a)}`)).join("");
    if (k === 1)
        console.log(`${pad}view${attrs}`);
    else if (k === 2)
        console.log(`${pad}text${attrs}`);
    else if (k === 3)
        console.log(`${pad}button${attrs}`);
    else
        console.log(`${pad}"${textOf(n)}"`);
    for (let c = firstChildOf(n); c !== 0; c = nextSiblingOf(c))
        dump(c, depth + 1);
}
interface ButtonProps {
    label: () => string;
    class?: string;
    onClick?: (e: import("@lapisui/core").MouseEvent) => void;
    use?: readonly import("@lapisui/core").Attachment<import("@lapisui/core").Element>[];
    disabled?: boolean;
    ref?: (n: import("@lapisui/core").Element) => void;
}
// remaining properties spread onto the element (the splitProps idiom)
function Button({ label, ...rest }: ButtonProps) {
    return <LapisButton data-state="btn" {...rest}>{label()}</LapisButton>;
}
interface RowProps {
    title: Signal<string>;
    count: Signal<number>;
    note: string;
}
function Row(props: RowProps) {
    return <Text>{props.title.value} × {props.count.value} ({props.note})</Text>;
}
// forwarding between components: spread + override
function Labeled(props: RowProps) {
    return <View><Row title={props.title} count={props.count} note={props.note + "!"}/></View>;
}
// the mergeProps idiom: defaults first, passed values after
const defaults = { note: "default" };
function WithDefaults(props: {
    title: Signal<string>;
    count: Signal<number>;
    note?: string;
}) {
    const merged = { title: props.title, count: props.count, note: props.note ?? defaults.note };
    return <Row title={merged.title} count={merged.count} note={merged.note ?? "?"}/>;
}
const title = signal("apples");
const count = signal(1);
const label = signal("press");
let pressed = 0;
let btn = 0;
let plain = 0;
const common = { class: "p-2 m-1", tabIndex: 0, "aria-label": "common" };
const renderedApp = renderNativeTest(() => (<View>
    <Button use={[a11y({ tabIndex: common.tabIndex, label: common["aria-label"] })]} label={() => label.value} class={common.class} onClick={(e) => console.log(`clicked ${++pressed} at ${e.type}`)} ref={(n) => (btn = nativeNode(n))}/>
    <Button label={() => "plain"} disabled ref={(n) => (plain = nativeNode(n))}/>
    <Labeled title={title} count={count} note="n"/>
    <WithDefaults title={title} count={count}/>
    <WithDefaults title={signal("fixed")} count={signal(7)} note="given"/>
    <View {...{ class: "m-1", use: [a11y({ role: "group" })] }} class="p-2"/>
  </View>));
dump(renderedApp.root, 0);
console.log("-- signals read through spread props");
(title.value = "pears");
(count.value = ((c) => c + 1)(count.peek()));
(label.value = "PRESS");
console.log("-- handlers come through the spread");
dispatch(btn, 0);
dispatch(plain, 0);
dump(renderedApp.root, 0);
