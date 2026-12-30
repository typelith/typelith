// The Linux window probe that xvfb-e2e.mjs drives. Offscreen (LITH_UI_WINDOW=0) it writes the golden frames
// a.png (initial) and b.png (after the toggle); in a window it prints "ready" once the first frames are on screen, toggles
// when the real pointer (XTEST) clicks the button, prints "settled" once the new frame is up, and stops on "stop" in its
// out directory or after 30 s.
import { View } from "@lapisui/core";
import { Button } from "@lapisui/primitives/button";
import { signal } from "@lapisui/core/signals";
import { renderNativeTest } from "@lapisui/core/native-test";
import * as process from "lith:process";
import { existsSync } from "lith:fs";

const out = process.env["LITH_E2E_OUT"] ?? ".";
const windowed = process.env["LITH_UI_WINDOW"] !== "0";
const on = signal(false);

function App() {
  return <View class="w-full h-full p-6 flex flex-row items-start gap-6 bg-slate-800">
    <Button onClick={(e) => { on.value = !on.value; console.log("clicked " + e.clientX + " " + e.clientY); }}
      class={"w-32 h-24 rounded-xl " + (on.value ? "bg-emerald-400" : "bg-sky-500")} />
    <View class="w-24 h-24 rounded-full bg-amber-300" />
    <View class="flex-1 h-24 rounded-md border-4 border-rose-500 bg-white" />
  </View>;
}

// Offscreen, the size that the window came to have (LITH_E2E_SIZE).
const [width, height] = (process.env["LITH_E2E_SIZE"] ?? "400x160").split("x").map(Number);
const app = renderNativeTest(App, { width: width!, height: height!, mode: "vsync", clearColor: 0x1e293bff });

// The next frame, or 100 ms: an idle window presents nothing, so waiting for a frame alone never ends. Only one frame may be awaited
// at a time, so a wait that timed out is taken up again by the next one.
let pending: Promise<void> | undefined;
async function frames(n: number): Promise<void> {
  for (let i = 0; i < n; i++) {
    pending ??= app.frameAsync().then(() => { pending = undefined; });
    await Promise.race([pending, new Promise<void>(resolve => setTimeout(resolve, 100))]);
  }
}

async function main(): Promise<void> {
  await frames(20);
  if (!windowed) {
    app.capture(out + "/a.png");
    await frames(3);
    on.value = true;
    await frames(20);
    app.capture(out + "/b.png");
    await frames(3);
    app.stop();
    return;
  }
  console.log("ready");
  const t0 = performance.now();
  while (!on.value && performance.now() - t0 < 30000) await frames(1);
  await frames(20);
  console.log(on.value ? "settled" : "no click");
  while (!existsSync(out + "/stop") && performance.now() - t0 < 30000) await frames(1);
  app.stop();
}
main();
