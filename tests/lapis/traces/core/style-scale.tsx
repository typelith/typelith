// Tailwind v4 spacing: any number x 4px base (h-13, gap-4.5, max-w-20), negative margins (-ml-1, -mt-2) and arbitrary radii (rounded-[6px])
// resolve at compile time to the same boxes on Node and native.
import { View } from "@lapisui/core";
import { nativeNode } from "@lapisui/core/native";
import { renderNativeTest, nodeX, nodeY, nodeW, nodeH } from "@lapisui/core/native-test";
let a = 0;
let b = 0;
let c = 0;
let d = 0;
function App() {
    return (<View class="flex flex-row gap-4.5 p-2 w-full h-full">
      <View ref={(n) => (a = nativeNode(n))} class="w-13 h-15 shrink-0 bg-red-500"/>
      <View ref={(n) => (b = nativeNode(n))} class="-ml-1 w-10 h-10 shrink-0 rounded-[6px] bg-blue-500"/>
      <View ref={(n) => (c = nativeNode(n))} class="-mt-2 w-10 h-10 shrink-0 bg-green-500"/>
      <View ref={(n) => (d = nativeNode(n))} class="max-w-20 w-40 h-4 shrink-0 bg-gray-500"/>
    </View>);
}
const app = renderNativeTest(App, { width: 400, height: 300 });
function boxOf(n: number): string {
    return nodeX(n) + " " + nodeY(n) + " " + nodeW(n) + " " + nodeH(n);
}
app.frame();
console.log("a " + boxOf(a));
console.log("b " + boxOf(b));
console.log("c " + boxOf(c));
console.log("d " + boxOf(d));
