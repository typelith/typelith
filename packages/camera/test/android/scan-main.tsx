// The application of ../scanner.android.test.mjs: a page with the camera's preview and a scanner, and a field for the code when there is no
// camera to use. It logs what happens, never the text of a code.
import { Input, View, Window, ref } from "@lapisui/core";
import type { Element, InputElement } from "@lapisui/core";
import { open, permission, type CameraSession } from "@lapisui/camera";
import { show } from "@lapisui/camera/preview";
import { scan } from "@lapisui/camera/scanner";
import { logLine } from "../../../bindgen-android/test-support/log.js";

const EXPECTED = "example-link://pair?host=box.example.net:8443&code=493817";
const page = ref<Element>(), field = ref<InputElement>();
let session: CameraSession | undefined, hide: Disposable | undefined, round = 0;

async function code(f: () => Promise<unknown>): Promise<string> {
  try { await f(); return "ok"; } catch (e) { return (e as { code?: string }).code ?? String(e); }
}

async function start(): Promise<void> {
  const mine = ++round;
  try { session = await open(); }
  catch (e) { logLine(`refused ${mine} ${(e as { code?: string }).code ?? String(e)} ${await permission.get()}`); return; }
  hide = show(session, page.value!);
  logLine(`shown ${mine}`);
}
async function read(): Promise<void> {
  const mine = ++round;
  try {
    for await (const { format, value } of scan(session!)) {
      logLine(`read ${mine} ${format} ${value === EXPECTED}`);
      return;
    }
    logLine(`read ${mine} ended`);
  } catch (e) { logLine(`read ${mine} ${(e as { code?: string }).code ?? String(e)}`); }
}
async function leave(): Promise<void> {
  if (hide !== undefined) hide[Symbol.dispose]();
  const last = session!;
  await last.close();
  logLine("left " + await code(() => last.capture()) + " " + await code(() => scan(last)[Symbol.asyncIterator]().next()));
}

// The keys the test presses
const actions: Record<string, () => Promise<void>> = {
  b: start, s: read, q: leave,
  p: async () => { field.value!.value = EXPECTED; field.value!.focus(); },
  o: async () => { logLine("option " + await code(() => scan(session!, { formats: ["ean_13"] })[Symbol.asyncIterator]().next())); },
};

function App() {
  return <View class="w-full h-full bg-black pt-24" tabIndex={0} ref={e => queueMicrotask(() => e.focus())}
    onKeyDown={e => { if (e.ctrlKey) void actions[e.key]?.(); }}>
    <View class="w-full h-64 bg-sky-800" ref={page} />
    <Input class="w-full h-12 bg-white px-3" ref={field}
      onFocus={() => logLine("focused")}
      onInput={e => logLine(e.currentTarget.value === "" ? "cut" : "pasted " + (e.currentTarget.value === EXPECTED))} />
  </View>;
}

const win = Window.open(() => App(), { clearColor: 0x000000ff });
logLine("ready");
void win.closed.then(() => logLine("closed"));
