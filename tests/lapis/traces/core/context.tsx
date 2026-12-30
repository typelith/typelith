import { Text, View } from "@lapisui/core";
import { Button } from "@lapisui/primitives/button";
import { signal, type Signal } from "@lapisui/core/signals";
import { nativeNode } from "@lapisui/core/native";
// `<Ctx.Provider value={…}>` lets components built under it get the value through useContext(Ctx) (nearest Provider, otherwise the
// default). Not tracked: the value may be a signal, and reading it is an ordinary read; it may also be an object holding signals. A nested Provider shadows outer ones; Show branches and For rows
// built under a Provider find it too; event handlers have no context and get the default. Context follows the code (a reaction remembers the context it was created in), not the owner tree.
import { createContext, Show, For } from "@lapisui/core";
import { renderNativeTest, dispatch, traceNodeCalls } from "@lapisui/core/native-test";
traceNodeCalls(true);
const Theme = createContext<string>("light");
const zero = signal(0);
const Count = createContext<Signal<number>>(zero);
interface Store {
    readonly name: Signal<string>;
    readonly bump: () => void;
}
const StoreCtx = createContext<Store | null>(null);
function Label(props: {
    tag: string;
}) {
    const theme = Theme.value;
    const count = Count.value;
    return <Text>{props.tag}: {theme} {count.value}</Text>;
}
function StoreView() {
    const store = StoreCtx.value;
    if (store === null)
        return <Text>no store</Text>;
    const s: Store = store;
    return <Button ref={(n) => (storeBtn = nativeNode(n))} onClick={() => { s.bump(); console.log(`theme in a handler: ${Theme.value}`); }}>{s.name.value}</Button>;
}
const n = signal(1);
const m = signal(100);
const open = signal(true);
const rows = signal<readonly string[]>(["r1"]);
const name = signal("store-a");
const store: Store = { name, bump: () => (name.value = name.value + "+") };
let storeBtn = 0;
renderNativeTest(() => (<View>
    <Label tag="outside"/>
    <StoreView />
    <Theme.Provider value="dark">
      <Label tag="dark"/>
      <Count.Provider value={n}>
        <View>
          <Label tag="dark n"/>
          <Theme.Provider value="nested">
            <Label tag="nested n"/>
          </Theme.Provider>
          <For each={rows.value}>{(r) => <Label tag={r}/>}</For>
        </View>
      </Count.Provider>
      <View>
        <Show when={open.value}>
          <Count.Provider value={m}>
            <Label tag="in show"/>
          </Count.Provider>
        </Show>
        <Show when={open.value}>
          <Label tag="show without provider"/>
        </Show>
      </View>
    </Theme.Provider>
    <StoreCtx.Provider value={store}>
      <StoreView />
    </StoreCtx.Provider>
  </View>));
console.log("-- n and m change");
(n.value = 2);
(m.value = 200);
console.log("-- a new For row finds the provider");
(rows.value = ["r1", "r2"]);
console.log("-- close and reopen the Show: a new Provider owner");
(open.value = false);
(m.value = 300);
(open.value = true);
(m.value = 400);
console.log("-- an object of accessors through the context");
dispatch(storeBtn, 0);
console.log("done");
