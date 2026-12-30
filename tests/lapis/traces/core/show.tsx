import { Text, View } from "@lapisui/core";
import { Button } from "@lapisui/primitives/button";
import { signal, defer, type Signal } from "@lapisui/core/signals";
import { nativeNode } from "@lapisui/core/native";
// <Show when> / <Else>: switching branches disposes the old branch (onCleanup) before removing nodes; when the value of when is unchanged (true → true)
// the branch is not rebuilt; holes in a branch subscribe to their own signals and stop updating once the branch is disposed.
import { Show, Else } from "@lapisui/core";
import { dispatch, renderNativeTest, traceNodeCalls } from "@lapisui/core/native-test";
traceNodeCalls(true);
let toggle = 0;
let bump = 0;
function Panel(props: {
    n: Signal<number>;
}) {
    defer(() => console.log("panel cleanup"));
    return <Text>n = {props.n.value}</Text>;
}
function App() {
    const open = signal(false);
    const n = signal(1);
    return (<View>
      <Button ref={(b) => (toggle = nativeNode(b))} onClick={() => (open.value = !open.value)}>toggle</Button>
      <Show when={open.value}>
        <Panel n={n}/>
        <Else><Text>closed</Text></Else>
      </Show>
      <Button ref={(b) => (bump = nativeNode(b))} onClick={() => (n.value = n.value + 1)}>bump</Button>
      <Text>{open.value ? "open" : "shut"}</Text>
    </View>);
}
renderNativeTest(() => <App />);
dispatch(bump, 0);
// the branch is the fallback: Panel does not exist
dispatch(toggle, 0);
dispatch(bump, 0);
dispatch(toggle, 0);
dispatch(bump, 0);
// Panel is disposed: no update
dispatch(toggle, 0);
console.log("done");
