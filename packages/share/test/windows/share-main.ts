// Built for Windows by ../windows.test.mjs and run in the VM's console session:
// tests canShare, prepare, share (real IDataTransferManagerInterop::GetForWindow + ShowShareUIForWindow),
// and typed UNSUPPORTED_OPTION errors on empty payloads or unsupported file streams.
import { canShare, prepare, share, PlatformError } from "@lapisui/share";
import { dlopen } from "lith:ffi";

const { functions: user32 } = dlopen("user32.dll", {
  CreateWindowExW: { arguments: ["uint32", "buffer", "buffer", "uint32", "int32", "int32", "int32", "int32", "pointer", "pointer", "pointer", "pointer"], return: "pointer" },
  GetForegroundWindow: { arguments: [], return: "pointer" },
  GetClassNameW: { arguments: ["pointer", "buffer", "int32"], return: "int32" },
  PostMessageW: { arguments: ["pointer", "uint32", "uint64", "int64"], return: "int32" },
  WindowFromPoint: { arguments: ["int64"], return: "pointer" },
  SetCursorPos: { arguments: ["int32", "int32"], return: "int32" },
  mouse_event: { arguments: ["uint32", "uint32", "uint32", "uint32", "uint64"], return: "void" },
  PeekMessageW: { arguments: ["buffer", "pointer", "uint32", "uint32", "uint32"], return: "int32" },
  DispatchMessageW: { arguments: ["buffer"], return: "int64" },
});
const wide = (text: string): Uint8Array => Uint8Array.from([...text, "\0"].flatMap(c => [c.charCodeAt(0), 0]));
const WS_EX_TOPMOST = 8, WS_VISIBLE_OVERLAPPED = 0x10cf0000, WM_CLOSE = 0x10, LEFT_DOWN = 2, LEFT_UP = 4, X = 90, Y = 120;
const own = user32.CreateWindowExW(WS_EX_TOPMOST, wide("EDIT"), wide("share"), WS_VISIBLE_OVERLAPPED, 20, 20, 300, 200, 0n, 0n, 0n, 0n);
const message = new Uint8Array(48);
const pump = setInterval(() => { while (user32.PeekMessageW(message, 0n, 0, 0, 1) !== 0) user32.DispatchMessageW(message); }, 10);
async function until(what: string, done: () => boolean): Promise<void> {
  for (let i = 0; !done(); i++) {
    if (i === 500) throw new Error(what);
    await new Promise<void>(resolve => setTimeout(() => resolve(), 20));
  }
}
/** What a person does before they share again: the sheet has the foreground, which Windows gives back only for input, and without it there is
 *  no second sheet. */
async function backToTheProgram(): Promise<void> {
  const name = new Uint8Array(128);
  let sheet = 0n;
  await until("there is no share sheet", () => {
    sheet = user32.GetForegroundWindow();
    return new TextDecoder("utf-16le").decode(name.subarray(0, 2 * user32.GetClassNameW(sheet, name, 64))) === "ApplicationFrameWindow";
  });
  user32.PostMessageW(sheet, WM_CLOSE, 0n, 0n);
  await until("the share sheet does not close", () => user32.GetForegroundWindow() !== sheet);
  await until("another window covers that of the test", () => user32.WindowFromPoint(BigInt(Y) << 32n | BigInt(X)) === own);
  user32.SetCursorPos(X, Y);
  user32.mouse_event(LEFT_DOWN, 0, 0, 0, 0n);
  user32.mouse_event(LEFT_UP, 0, 0, 0, 0n);
  await until("the window of the test does not get the foreground", () => user32.GetForegroundWindow() === own);
}

console.log("can-empty " + String(canShare({})));
console.log("can-text " + String(canShare({ title: "Lith", text: "Hello Share" })));
console.log("can-url " + String(canShare({ title: "Lith", url: "https://example.com" })));
const prep = await prepare({ title: "Lith Share Test", text: "Hello from the test", url: "https://example.com" });
const res = await share(prep);
await backToTheProgram();
await prep.close();
console.log("result " + JSON.stringify(res));
// More than a process has slots for one kind of native callback (16).
let repeated = 0;
for (; repeated < 20; repeated++) {
  await share({ title: "Lith", text: "again " + String(repeated) });
  await backToTheProgram();
}
console.log("repeated " + String(repeated));
try {
  await share({});
} catch (e) {
  console.log("empty-err " + (e instanceof PlatformError ? e.code : String(e)));
}
clearInterval(pump);
