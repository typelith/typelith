import { signal } from "@lapisui/core/signals";
import { View, Scroll, For } from "@lapisui/core";
import { Sheet } from "@lapisui/primitives";
import { renderNativeTest, scrollTo } from "@lapisui/core/native-test";
import { nativeNode } from "@lapisui/core/native";
import { presented } from "@lapisui/core/compositor";
let list = 0, sheet = 0;
let progress!: { peek(): number };
type Edge = "bottom" | "left" | "right" | "top";
const edges = signal<Edge[]>(["bottom"]);
function App() {
  return <For each={edges.value}>{(direction: Edge) => {
    const horizontal = direction === "left" || direction === "right";
    return <Sheet direction={direction} progress={value => progress = value} defaultOpen={true}><Sheet.Portal>
      <Sheet.Popup class="w-[200px] h-[300px] bg-white" ref={el => sheet = nativeNode(el)}>
        <Scroll horizontal={horizontal} class="w-full h-full" ref={el => list = nativeNode(el)}>
          <View class={horizontal ? "w-[800px] h-full bg-white" : "w-full h-[900px] bg-white"}/>
        </Scroll>
      </Sheet.Popup>
    </Sheet.Portal></Sheet>;
  }}</For>;
}
const app = renderNativeTest(App, {width: 200, height: 300});
app.frame(); app.frame();
function checkProgress(offset: number, size: number): void {
  const value = progress.peek();
  if (!(Math.abs(value - (1 - offset / size)) < 1e-6)) console.log("FAIL progress " + value + " for " + offset + "/" + size);
}
function check(d: number, s: number): void {
  checkProgress(d, 300);
  const a = presented(app.groupOf(sheet)), b = presented(app.groupOf(list));
  console.log(a !== null && b !== null && a.y === d && b.scrollY === s ? "ok" : "FAIL " + a?.y + "/" + b?.scrollY);
}
check(0, 0);
app.touch(1, 80, 100); app.frame();
app.touch(2, 80, 140); app.frame(); check(40, 0);
app.touch(2, 80, 70); app.frame(); check(0, 30);
app.touch(2, 80, 120); app.frame(); check(20, 0);
app.touch(4, 80, 120); app.frame(); app.frame(); check(0, 0);

// At top/left the seam is the far scroll edge. Cross it both ways without lifting.
function verifyEdge(direction: "left" | "right" | "top"): void {
  const horizontal = direction !== "top", sign = direction === "right" ? 1 : -1;
  const edge = sign > 0 ? 0 : 600;
  edges.value = [direction];
  app.frame(); app.frame();
  if (edge) {
    scrollTo(list, horizontal ? {left: edge} : {top: edge});
    app.frame();
  }
  function sample(phase: number, distance: number, offset: number, scroll: number): void {
    const at = 100 + sign * distance;
    app.touch(phase, horizontal ? at : 100, horizontal ? 100 : at);
    app.frame(); app.frame();
    const a = presented(app.groupOf(sheet)), b = presented(app.groupOf(list));
    checkProgress(offset, horizontal ? 200 : 300);
    const d = horizontal ? a?.x : a?.y, s = horizontal ? b?.scrollX : b?.scrollY;
    if (d !== sign * offset || s !== edge + sign * scroll) console.log("FAIL " + direction + " " + distance + " " + d + "/" + s);
  }
  sample(1, 0, 0, 0);
  sample(2, 40, 40, 0);
  sample(2, -30, 0, 30);
  sample(2, 20, 20, 0);
  sample(4, 20, 0, 0);
}
verifyEdge("left");
verifyEdge("right");
verifyEdge("top");
app.stop();
