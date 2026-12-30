// Long press: press({ onLongPress }) on the native host (gestures.ts; long press after 500 ms, cancelled by moving more than 8 px).
// The timer is a host timer (event loop), so after pressing let the event loop run long enough (waitIoAsync). After a long press the pointer's release and click are swallowed; dragging cancels it.
// A tap is onClick; a tap that must be pointer-only and not a drag is for the app to decide (detail and press point).
import { View, press } from "@lapisui/core";
import { nativeNode } from "@lapisui/core/native";
import { renderNativeTest, screenX, screenY, nodeW, nodeH } from "@lapisui/core/native-test";

const log: string[] = [];
let cell = 0;
let downX = 0;
function App() {
  return (<View class="flex flex-col gap-2 p-3 w-full h-full bg-white">
    <View ref={(n) => (cell = nativeNode(n))} class="w-16 h-10 bg-blue-500" use={[press({ onLongPress: () => log.push("long") })]}
      onPointerDown={(e) => (downX = e.clientX)} onClick={(e) => { if (e.detail !== 0 && Math.abs(e.clientX - downX) <= 8) log.push("tap"); }}/>
  </View>);
}
const app = renderNativeTest(App, { width: 120, height: 80 });

function check(name: string, ok: boolean): void {
  console.log((ok ? "ok " : "FAIL ") + name);
}
async function main(): Promise<void> {
  app.frame();
  const x = Math.round(screenX(cell) + nodeW(cell) / 2), y = Math.round(screenY(cell) + nodeH(cell) / 2);
  console.log("-- a short press is a tap");
  app.pointerDown(x, y);
  app.frame();
  app.pointerUp(x, y);
  app.frame();
  console.log("log " + log.join(" "));
  check("tap", log.length === 1 && log[0] === "tap");
  log.length = 0;
  console.log("-- hold for 600 ms: long press, and the release is not a tap");
  app.pointerDown(x, y);
  await app.waitIoAsync(600);
  app.frame();
  check("long press fired while held", log.length === 1 && log[0] === "long");
  app.pointerUp(x, y);
  app.frame();
  console.log("log " + log.join(" "));
  check("no tap after a long press", log.length === 1);
  log.length = 0;
  console.log("-- move 20 px while held: no long press");
  app.pointerDown(x, y);
  app.move(x + 20, y);
  await app.waitIoAsync(600);
  app.pointerUp(x + 20, y);
  app.frame();
  console.log("log " + log.join(" "));
  check("dragging cancels the long press", log.length === 0);
  app.stop();
}
void main();
