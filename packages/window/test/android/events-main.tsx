// E2E program for @lapisui/window on Android: prints every focus, blur and resize while its interface keeps drawing.
import { Text, View, render } from "@lapisui/core";
import { signal } from "@lapisui/core/signals";
import { currentWindow } from "@lapisui/window";
import { logLine } from "../../../bindgen-android/test-support/log.js";

async function main(): Promise<void> {
  const ticks = signal(0);
  const app = render(() => <View class="flex w-full h-full bg-sky-800 items-center justify-center"><Text class="text-white">{String(ticks.value)}</Text></View>, { clearColor: 0x075985ff });
  void (async () => { for await (const event of currentWindow().events()) logLine("event " + event.type); })();
  setInterval(() => { ticks.value++; }, 100);
  await app.nextFrame();
  logLine("ready");
}
main().catch((e: unknown) => logLine("error " + String(e)));
