// E2E program for Lapis Window on Android: prints every focus, blur and resize transition while its interface keeps drawing.
import { Text, View, Window } from "@lapisui/core";
import { effect, signal } from "@lapisui/core/signals";
import { logLine } from "../../../bindgen-android/test-support/log.js";

async function main(): Promise<void> {
  const ticks = signal(0);
  const win = Window.open(w => {
    let prevActive: boolean | undefined;
    let prevSize: string | undefined;
    effect(() => {
      const active = w.active;
      if (prevActive !== undefined && active !== prevActive) logLine("event " + (active ? "focus" : "blur"));
      prevActive = active;
    });
    effect(() => {
      const size = `${w.innerWidth}x${w.innerHeight}`;
      if (prevSize !== undefined && size !== prevSize) logLine("event resize");
      prevSize = size;
    });
    return <View class="flex w-full h-full bg-sky-800 items-center justify-center"><Text class="text-white">{String(ticks.value)}</Text></View>;
  }, { clearColor: 0x075985ff });
  setInterval(() => { ticks.value++; }, 100);
  await win.opened;
  logLine("ready");
}
main().catch((e: unknown) => logLine("error " + String(e)));
