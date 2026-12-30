import { Text, View } from "@lapisui/core";
import { signal, effect, defer, type Signal } from "@lapisui/core/signals";
import { renderNativeTest, traceNodeCalls } from "@lapisui/core/native-test";
traceNodeCalls(true);
const tick = signal(0);
function Child(props: {
    name: string;
    tick: Signal<number>;
}) {
    effect(() => {
        console.log(`${props.name} sees tick ${props.tick.value}`);
        defer(() => console.log(`${props.name} effect cleanup`));
    });
    defer(() => console.log(`${props.name} cleanup`));
    return (<Text>
      {props.name} {props.tick.value}
    </Text>);
}
const which = signal(true);
const unmount = renderNativeTest(() => (<View>
    {which.value ? <Child name="A" tick={tick}/> : <Child name="B" tick={tick}/>}
    <Text>footer</Text>
  </View>));
(tick.value = 1);
console.log("-- switch to B");
(which.value = false);
(tick.value = 2);
console.log("-- unmount");
unmount.dispose();
(tick.value = 3);
console.log("end");
