import { View, Text, refresh } from "@lapisui/core";
import { Button } from "@lapisui/primitives/button";
import { signal, defer } from "@lapisui/core/signals";
import { nativeNode } from "@lapisui/core/native";
import { renderNativeTest, traceNodeCalls, dispatch } from "@lapisui/core/native-test";
// refresh(): rebuild the UI tree from the root. Component functions run again, defer cleanups of the old tree run and old nodes are removed; module-level signals are kept;
// several calls within one microtask merge into one; after the rebuild a single child is still attached under the test UI root (the new node is visible in the frame).
const store = signal(1);
let renders = 0;
let button = 0;
function App() {
    renders++;
    const local = signal(0);
    const version = renders;
    defer(() => console.log("cleanup render " + version));
    return (<View class="flex flex-col gap-2 p-2">
      <Text>{"render " + version + " store " + store.value + " local " + local.value}</Text>
      <Button ref={(n) => (button = nativeNode(n))} onClick={() => { local.value++; store.value++; }}>bump</Button>
    </View>);
}
traceNodeCalls(true);
const app = renderNativeTest(App, { width: 200, height: 120 });
app.traceTransactions(true);
app.frame();
dispatch(button, 0);
app.frame();
console.log("-- refresh x3 in one microtask");
app.refresh();
refresh();
app.refresh();
console.log("renders before the microtask " + renders);
await Promise.resolve();
console.log("renders after " + renders);
app.frame();
dispatch(button, 0);
app.frame();
console.log("-- stop");
app.stop();
console.log("end");
