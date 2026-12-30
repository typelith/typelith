import { View, Text } from "@lapisui/core";
import { Button } from "@lapisui/primitives/button";
import { signal, computed } from "@lapisui/core/signals";
import { nativeNode } from "@lapisui/core/native";
import { dispatch, renderNativeTest, traceNodeCalls } from "@lapisui/core/native-test";
traceNodeCalls(true);
let btn = 0;
function Counter(props: {
    label: string;
}) {
    const count = signal(0);
    const doubled = computed(() => count.value * 2);
    return (<View class="flex gap-2">
      <Text>
        {props.label}: {count.value} ({doubled.value})
      </Text>
      <Button ref={(n) => (btn = nativeNode(n))} onClick={() => (count.value = count.value + 1)}>
        +
      </Button>
    </View>);
}
renderNativeTest(() => <Counter label="clicks"/>);
dispatch(btn, 0);
dispatch(btn, 0);
