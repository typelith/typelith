// One physical press crosses the open boundary in both directions.
import { View, Scroll } from "@lapisui/core";
import { nativeNode } from "@lapisui/core/native";
import { drag, motionValue } from "@lapisui/core/motion";
import { renderNativeTest } from "@lapisui/core/native-test";
import { presented } from "@lapisui/core/compositor";

const y = motionValue(0);
let sheet = 0, list = 0, cancels = 0, clicks = 0, ups = 0;
function App() {
  return <View class="w-full h-full" ref={n => sheet = nativeNode(n)}
    style={{translateY: y}} use={drag({y,axis:"y",drawer:true,constraints:{top:0,bottom:200}})}
    onPointerCancel={() => cancels++} onPointerUp={() => ups++} onClick={() => clicks++}>
    <Scroll class="w-full h-full" ref={n => list = nativeNode(n)}>
      <View class="w-full h-[900px] bg-white"/>
    </Scroll>
  </View>;
}
const app = renderNativeTest(App, {width: 200, height: 300});
app.frame();
function sample(phase: number, at: number): void {
  app.touch(phase, 80, at);
  app.frame();
}
function check(d: number, s: number): void {
  const a = presented(app.groupOf(sheet)), b = presented(app.groupOf(list));
  console.log(a !== null && b !== null && a.y === d && b.scrollY === s ? "ok " + d + "/" + s : "FAIL " + a?.y + "/" + b?.scrollY);
}
sample(1, 150);
sample(2, 190); check(40, 0);
sample(2, 210); check(60, 0);
sample(2, 175); check(25, 0);
sample(2, 130); check(0, 20);
sample(2, 80); check(0, 70);
sample(2, 30); check(0, 120);
sample(2, 100); check(0, 50);
sample(2, 185); check(35, 0);
sample(2, 150); check(0, 0);
sample(3, 150);
sample(1, 150);
sample(4, 20);
check(0, 0);
console.log(cancels === 2 && clicks === 0 && ups === 0 ? "ok cancel" : "FAIL cancel " + cancels + "/" + clicks + "/" + ups);
// Recognition must beat Up even if all three samples precede the next frame.
app.touch(1, 80, 150);
app.touch(2, 80, 120);
app.touch(3, 80, 120);
app.frame();
check(0, 30);
sample(1, 150);
sample(2, 130);
sample(2, 110);
sample(3, 110);
const moving = presented(app.groupOf(list))!.scrollY;
sample(1, 100);
sample(3, 100);
app.frame();
const frozen = presented(app.groupOf(list))!.scrollY;
console.log(moving > 70 && moving === frozen && cancels === 5 && !ups && !clicks ? "ok stop" : "FAIL stop " + moving + "/" + frozen + "/" + cancels);
sample(1, 100);
sample(3, 100);
console.log(clicks === 1 && ups === 1 ? "ok tap" : "FAIL tap " + clicks + "/" + ups);
app.stop();
