// The window idle-e2e.mjs watches: nothing happens in it but what a single timer starts (LITH_E2E_CASE).
import { Show, View, Window, type ScrollElement, Scroll } from "@lapisui/core";
import { motionValue } from "@lapisui/core/motion";
import { signal } from "@lapisui/core/signals";
import * as process from "lith:process";
import { existsSync } from "lith:fs";

const out = process.env["LITH_E2E_OUT"] ?? ".", which = process.env["LITH_E2E_CASE"] ?? "";
const x = motionValue(0);
const pulsing = signal(which === "pulse" || which === "hidden");
let scroller: ScrollElement | undefined;

function App() {
  return <View class="w-full h-full bg-white">
    <View class="absolute left-0 top-0 w-10 h-10 bg-red-500" style={{ translateX: x }} />
    <Show when={pulsing.value}><View class="absolute left-0 top-20 w-10 h-10 bg-black animate-pulse" /></Show>
    <Scroll ref={(el) => { scroller = el; }} class="absolute left-0 top-40 w-10 h-10">
      <View class="w-10 h-10 shrink-0 bg-white" /><View class="w-10 h-10 shrink-0 bg-black" />
    </Scroll>
  </View>;
}

Window.open(App, { width: 400, height: 300 });
setTimeout(async () => {
  console.log("start");
  if (which === "animate") {
    await x.animateTo(100, { duration: 0.2 });
    console.log("done");
  } else if (which === "set") x.set(100);
  else if (which === "scroll") scroller!.scrollTo({ top: 40 });
  else pulsing.value = false;
}, which === "hidden" ? 9000 : which === "pulse" ? 2500 : 1500);
setInterval(() => { if (existsSync(out + "/stop")) process.exit(0); }, 100);
