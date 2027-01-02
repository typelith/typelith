// The Lapis application of ../android.test.mjs: a full-window sky-800 view with one Input. It logs a run id (a new process or a
// second lith_ts_main shows as another id), a beat, and the keys and values the Input reports.
import { Input, View, Window } from "@lapisui/core";
import { signal } from "@lapisui/core/signals";
import { logLine } from "../../../bindgen-android/test-support/log.js";

const id = Math.floor(Math.random() * 1e9);
const text = signal("");

function App() {
  return <View class="w-full h-full p-6 pt-24 bg-sky-800">
    <Input class="w-80 h-12 bg-white px-3" value={text.value}
      onKeyDown={e => logLine("key " + JSON.stringify([e.key, e.code, e.ctrlKey, e.altKey]))}
      onInput={e => { text.value = e.currentTarget.value; logLine("value " + JSON.stringify(text.value)); }} />
  </View>;
}

async function main(): Promise<void> {
  const win = Window.open(() => App(), { clearColor: 0x075985ff });
  let beat = 0;
  const timer = setInterval(() => logLine(`beat ${id} ${++beat}`), 500);
  logLine(`run ${id}`);
  await win.closed;
  clearInterval(timer);
  logLine(`closed ${id}`);
}
main().catch((e: unknown) => logLine("error " + String(e)));
