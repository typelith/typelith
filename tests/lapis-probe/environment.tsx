// Headless sessions have zero system insets. Give every edge a distinct nonzero
// extra length so dropping a mode or swapping an edge in the style table fails.
import { View, Scroll, Window, avoidKeyboard } from "@lapisui/core";
import { nativeNode } from "@lapisui/core/native";
import { renderNativeTest, nodeX, nodeY, nodeW, nodeH } from "@lapisui/core/native-test";

let inner = 0;
let dock = 0;
function App() {
  if (Window.innerWidth !== 300 || Window.safeArea.bottom !== 0 || Window.keyboard.height !== 0) {
    throw new Error("incorrect initial headless window");
  }
  const device = Window.pointer;
  if (device.kind !== "fine" || device.coarse || !device.hover) throw new Error("incorrect headless pointer");
  return <View class="w-full h-full flex flex-col px-safe-[7px] py-safe-[13px]">
    <Scroll use={[avoidKeyboard("scroll")]} class="w-full flex-1 min-h-0 pt-safe-[3px] pr-safe-[5px] pb-keyboard-[11px] pl-safe-[2px]"
      ref={el => { inner = nativeNode(el); }}>
      <View use={[avoidKeyboard("dock")]} class="w-full h-full" ref={el => { dock = nativeNode(el); }} />
    </Scroll>
  </View>;
}
const app = renderNativeTest(App, {width: 300, height: 200});
app.frame();
function check(node: number, x: number, y: number, w: number, h: number): void {
  if (nodeX(node) !== x || nodeY(node) !== y || nodeW(node) !== w || nodeH(node) !== h) {
    throw new Error("unexpected padding " + nodeX(node) + "," + nodeY(node) + "," + nodeW(node) + "," + nodeH(node));
  }
}
check(inner, 7, 13, 286, 174);
check(dock, 2, 3, 279, 160);
app.setViewport(200, 300);
app.frame();
check(inner, 7, 13, 186, 274);
check(dock, 2, 3, 179, 260);
console.log("environment padding OK");

// The same program can mount two live scenes on one isolate. Their UI
// handles may overlap numerically while layout, timers and owners differ.
import { createNativeWindowSession, withSurface } from "../../packages/lapis/src/host/native/native.js";
import { requestAnimationFrame } from "@lapisui/core/native-test";
import { activeWindow } from "@lapisui/core/window-runtime";
import { getNativeSession } from "../../packages/lapis/src/host/native/native.js";
import { requestWindowClose } from "../../packages/lapis/src/window/owner.js";
const windowHandle = activeWindow()!;
let cancelled = 0;
const unsubscribe = windowHandle.onClose(event => event.preventDefault());
requestWindowClose(getNativeSession().window, () => { cancelled++; });
if (cancelled !== 1 || app.stopped) throw new Error("close veto lost");
unsubscribe();
const first = createNativeWindowSession(1);
const second = createNativeWindowSession(2);
requestWindowClose(getNativeSession().window, () => { throw new Error("unexpected veto"); });
if (!app.stopped) throw new Error("default close lost");
app.stop();
let frames = 0;
function scene(width: number) {
  let child = 0;
  const instance = renderNativeTest(() =>
    <View class="w-full h-full px-safe-[7px]">
      <View class="w-full h-full" ref={el => { child = nativeNode(el); }} />
    </View>, { width, height: 120 });
  requestAnimationFrame(() => { frames += width; });
  return (): void => {
    instance.frame();
    if (nodeW(child) !== width - 14) throw new Error("foreign scene layout");
    instance.stop();
  };
}
const drawA = withSurface(first, () => scene(120));
const drawB = withSurface(second, () => scene(200));
withSurface(second, drawB);
if (frames !== 200) throw new Error("foreign animation callback");
withSurface(first, drawA);
if (Number(frames) !== 320) throw new Error("lost animation callback");
console.log("independent scenes OK");
