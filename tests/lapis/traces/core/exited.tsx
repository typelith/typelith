import { View, Text, Show, For, exit } from "@lapisui/core";
import { signal, defer } from "@lapisui/core/signals";
import { renderNativeTest, traceNodeCalls } from "@lapisui/core/native-test";
// App has no finishExits. The program is told at the declaration that an exit finished: onExited of Show, onExited(item) of For, exit(fn, { onDone });
// await app[Symbol.asyncDispose]() tears the tree down synchronously (no exit animation) and then waits for async cleanup.
traceNodeCalls(true);
const open = signal(true);
const items = signal(["a", "b", "c"]);
let release: (() => void) | undefined;
let showExited: (() => void) | undefined;
let cleanup: (() => void) | undefined;
const hold = exit(() => {
    console.log("exit starts");
    return new Promise<void>(resolve => { release = resolve; });
}, { onDone: () => console.log("exit onDone") });
function App() {
    defer(() => new Promise<void>(resolve => { cleanup = resolve; }).then(() => console.log("async cleanup done")));
    return (<View>
      <Show when={open.value} onExited={() => { console.log("Show onExited"); showExited?.(); }}>
        <Text use={hold}>held</Text>
      </Show>
      <For each={items.value} onExited={item => console.log("For onExited " + item)}>{item => <Text>{item}</Text>}</For>
    </View>);
}
const app = renderNativeTest(() => <App />);
console.log("-- remove row b (no exit: leaves at once)");
items.value = ["a", "c"];
console.log("-- hide the Show (exit holds the node)");
const gone = new Promise<void>(resolve => { showExited = resolve; });
open.value = false;
console.log("released? " + (release !== undefined));
release!();
await gone;
console.log("-- asyncDispose: no exits, waits for the async defer");
open.value = true;
const disposed = app[Symbol.asyncDispose]();
console.log("disposed synchronously; exit starts printed above only once");
cleanup!();
await disposed;
console.log("end");
