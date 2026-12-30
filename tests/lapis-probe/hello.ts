// Probe: the macro output of tests/lapis/traces/core/counter.tsx expanded by hand (no JSX; reactive props are getters, like the lapis-compiler output).
// It separates gaps on the application side from gaps in the syntax macro.
import { View, Text } from "@lapisui/core";
import { Button } from "@lapisui/primitives/button";
import { signal, computed } from "@lapisui/core/signals";
import { renderNative, nativeNode } from "@lapisui/core/native";
import { dispatch, createElement, traceNodeCalls } from "@lapisui/core/native-test";

traceNodeCalls(true);
const root = createElement(1);
let btn = 0;
function Counter(props: { readonly label: string }) {
  const count = signal(0);
  const doubled = computed(() => count.value * 2);
  return View({
    class: "flex gap-2",
    children: [
      Text({
        get children() {
          return [props.label, ": ", String(count.value), " (", String(doubled.value), ")"];
        },
      }),
      Button({ ref: (n) => { btn = nativeNode(n); }, onClick: () => { count.value = count.value + 1; }, children: "+" }),
    ],
  });
}
renderNative(() => Counter({ label: "clicks" }), root);
dispatch(btn, 0);
dispatch(btn, 0);
