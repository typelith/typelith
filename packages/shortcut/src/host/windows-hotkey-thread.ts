// The hotkey thread of @lapisui/shortcut on Windows (a lith:worker): RegisterHotKey(NULL, …) delivers WM_HOTKEY to the
// registering thread's message queue, so one thread owns every global hotkey of the process and blocks in GetMessageW.
// The main thread talks to it by PostThreadMessageW (the queue exists before "ready" is posted); it answers and reports
// presses through parentPort. WM_QUIT (posted when the last registration closes) ends the loop and the worker.
import { parentPort } from "lith:worker";
import { lastError, readPointer, readU32 } from "@typelith/bindgen-windows/win32";
import {
  GetCurrentThreadId, GetMessageW, HOT_KEY_MODIFIERS, MSG, PEEK_MESSAGE_REMOVE_TYPE, PeekMessageW, RegisterHotKey, UnregisterHotKey,
} from "../gen/windows.gen.js";
import { WM_HOTKEY, WM_LITH_REGISTER, WM_LITH_UNREGISTER, type HotkeyReply } from "./windows-hotkey-protocol.js";

const port = parentPort!;
const msg = new Uint8Array(MSG.size);
PeekMessageW(msg, 0n, 0, 0, PEEK_MESSAGE_REMOVE_TYPE.PM_NOREMOVE);
const post = (reply: HotkeyReply): void => { port.postMessage(reply); };
post({ type: "ready", id: GetCurrentThreadId(), error: 0 });
for (;;) {
  const got = GetMessageW(msg, 0n, 0, 0);
  if (got === 0) break;
  if (got < 0) {
    post({ type: "failed", id: 0, error: lastError() });
    break;
  }
  const message = readU32(msg, MSG.fields.message.offset);
  const wParam = readPointer(msg, MSG.fields.wParam.offset);
  const lParam = readPointer(msg, MSG.fields.lParam.offset);
  const id = Number(wParam & 0xffffn);
  if (message === WM_HOTKEY) {
    post({ type: "pressed", id, error: 0 });
  } else if (message === WM_LITH_REGISTER) {
    const modifiers = Number(lParam & 0xffffn) | HOT_KEY_MODIFIERS.MOD_NOREPEAT;
    const vk = Number((lParam >> 16n) & 0xffffn);
    const ok = RegisterHotKey(0n, id, modifiers, vk) !== 0;
    post({ type: "registered", id, error: ok ? 0 : lastError() });
  } else if (message === WM_LITH_UNREGISTER) {
    UnregisterHotKey(0n, id);
    post({ type: "unregistered", id, error: 0 });
  }
}
port.close();
