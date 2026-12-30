// The thread of one @lapisui/tray icon on Windows (a lith:worker): it owns a hidden top-level window (never
// HWND_MESSAGE: message-only windows miss the "TaskbarCreated" broadcast, so the icon would not come back after
// explorer.exe restarts), the Shell_NotifyIconW icon (NOTIFYICON_VERSION_4) and its context menu, and runs the message
// loop. Clicks and menu choices go to the main thread through parentPort; WM_UPDATE (posted by update()) changes the icon,
// WM_CLOSE (posted by close()) removes it and ends the loop. The thread then waits for the next icon, with the same window procedure.
import { sleepSync } from "lith:process";
import { parentPort } from "lith:worker";
import { FfiCallback, toBuffer } from "lith:ffi";
import { NativeBlock, hiWord, lastError, loWord, readI32, readU32, signedWord, wide, writePointer, writeU32, writeWideField } from "@typelith/bindgen-windows/win32";
import {
  AppendMenuW, CreateIconFromResourceEx, CreatePopupMenu, CreateWindowExW, DefWindowProcW, DestroyIcon, DestroyMenu,
  DestroyWindow, DispatchMessageW, GetDpiForMonitor, GetMessageW, GetModuleHandleW, MSG, MonitorFromRect, NOTIFYICONDATAW,
  NOTIFYICONIDENTIFIER, NOTIFY_ICON_MESSAGE, PostMessageW, PostQuitMessage, RECT, RegisterClassExW, RegisterWindowMessageW,
  SetForegroundWindow, SetThreadDpiAwarenessContext, Shell_NotifyIconGetRect, Shell_NotifyIconW, TrackPopupMenuEx,
  TranslateMessage, WNDCLASSEXW,
} from "../gen/windows.gen.js";
import { WM_UPDATE, decodeUpdate, type TrayReply, type TrayThreadData } from "./windows-tray-protocol.js";

const WM_DESTROY = 0x0002, WM_CLOSE = 0x0010, WM_NULL = 0x0000, WM_CONTEXTMENU = 0x007b;
const WM_LBUTTONUP = 0x0202, WM_LBUTTONDBLCLK = 0x0203, WM_RBUTTONUP = 0x0205, WM_MBUTTONUP = 0x0208, WM_MBUTTONDBLCLK = 0x0209;
const WM_RBUTTONDBLCLK = 0x0206;
const WM_TRAY = 0x8001; // WM_APP + 1: the icon's callback message
const NIF_MESSAGE = 0x01, NIF_ICON = 0x02, NIF_TIP = 0x04, NIF_SHOWTIP = 0x80;
const NOTIFYICON_VERSION_4 = 4;
const MF_STRING = 0x0, MF_GRAYED = 0x1, MF_CHECKED = 0x8;
const TPM_RIGHTBUTTON = 0x2, TPM_NONOTIFY = 0x80, TPM_RETURNCMD = 0x100;
const LR_DEFAULTCOLOR = 0;
const MDT_EFFECTIVE_DPI = 0, MONITOR_DEFAULTTONEAREST = 2;
/** DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 ((HANDLE)-4): Shell_NotifyIconGetRect then reports physical pixels. */
const PER_MONITOR_AWARE_V2 = (1n << 64n) - 4n;
const ICON_ID = 1;

const port = parentPort!;
let data: TrayThreadData = { icon: new Uint8Array(0), tooltip: "", menu: [], menuOnLeftClick: false };
const post = (reply: TrayReply): void => { port.postMessage(reply); };

SetThreadDpiAwarenessContext(PER_MONITOR_AWARE_V2);
const instance = GetModuleHandleW(0n);
const taskbarCreated = RegisterWindowMessageW(wide("TaskbarCreated"));
const loadIcon = (png: Uint8Array): bigint => CreateIconFromResourceEx(png, png.length, 1, 0x00030000, 0, 0, LR_DEFAULTCOLOR);
let icon = 0n;
let hwnd = 0n;

function iconData(flags: number): Uint8Array {
  const nid = new Uint8Array(NOTIFYICONDATAW.size);
  const f = NOTIFYICONDATAW.fields;
  writeU32(nid, f.cbSize.offset, NOTIFYICONDATAW.size);
  writePointer(nid, f.hWnd.offset, hwnd);
  writeU32(nid, f.uID.offset, ICON_ID);
  writeU32(nid, f.uFlags.offset, flags);
  writeU32(nid, f.uCallbackMessage.offset, WM_TRAY);
  writePointer(nid, f.hIcon.offset, icon);
  writeWideField(nid, f.szTip.offset, 128, data.tooltip);
  writeU32(nid, f.Anonymous.offset, NOTIFYICON_VERSION_4); // uVersion (union with uTimeout)
  return nid;
}

/** NIM_ADD + NIM_SETVERSION; the Win32 error of a failing NIM_ADD, else 0. */
function add(): number {
  const nid = iconData(NIF_MESSAGE | NIF_ICON | NIF_TIP | NIF_SHOWTIP);
  if (Shell_NotifyIconW(NOTIFY_ICON_MESSAGE.NIM_ADD, nid) === 0) return lastError() || -1;
  Shell_NotifyIconW(NOTIFY_ICON_MESSAGE.NIM_SETVERSION, nid);
  return 0;
}

/** Applies an update; the Win32 error of what failed, else 0. After an error the icon is as it was. */
function update(change: Partial<TrayThreadData>): number {
  const before = data, old = icon;
  if (change.icon !== undefined) {
    const next = loadIcon(change.icon);
    if (next === 0n) return lastError() || -1;
    icon = next;
  }
  data = { ...data, ...change };
  const error = Shell_NotifyIconW(NOTIFY_ICON_MESSAGE.NIM_MODIFY, iconData(NIF_ICON | NIF_TIP | NIF_SHOWTIP)) === 0 ? lastError() || -1 : 0;
  const unused = error === 0 ? old : icon;
  if (error !== 0) { data = before; icon = old; }
  if (unused !== icon) DestroyIcon(unused);
  return error;
}

/** The icon's rectangle in logical (96-DPI) screen coordinates, or null when the shell does not report one. */
function bounds(): TrayReply["bounds"] {
  const id = new Uint8Array(NOTIFYICONIDENTIFIER.size);
  writeU32(id, NOTIFYICONIDENTIFIER.fields.cbSize.offset, NOTIFYICONIDENTIFIER.size);
  writePointer(id, NOTIFYICONIDENTIFIER.fields.hWnd.offset, hwnd);
  writeU32(id, NOTIFYICONIDENTIFIER.fields.uID.offset, ICON_ID);
  const rect = new Uint8Array(RECT.size);
  if (Shell_NotifyIconGetRect(id, rect) !== 0) return null;
  const left = readI32(rect, RECT.fields.left.offset), top = readI32(rect, RECT.fields.top.offset);
  const right = readI32(rect, RECT.fields.right.offset), bottom = readI32(rect, RECT.fields.bottom.offset);
  const monitor = MonitorFromRect(rect, MONITOR_DEFAULTTONEAREST);
  const dpiX = new Uint8Array(4), dpiY = new Uint8Array(4);
  const scale = GetDpiForMonitor(monitor, MDT_EFFECTIVE_DPI, dpiX, dpiY) === 0 ? readU32(dpiX, 0) / 96 : 1;
  return { x: left / scale, y: top / scale, width: (right - left) / scale, height: (bottom - top) / scale };
}

function showMenu(x: number, y: number): void {
  const items = data.menu; // an update may come while the menu is open
  if (items.length === 0) return;
  const menu = CreatePopupMenu();
  for (let i = 0; i < items.length; i++) {
    const item = items[i]!;
    const flags = MF_STRING | (item.enabled === false ? MF_GRAYED : 0) | (item.checked === true ? MF_CHECKED : 0);
    AppendMenuW(menu, flags, BigInt(i + 1), wide(item.title.replaceAll("&", "&&")));
  }
  // The documented tray-menu sequence: foreground first (so the menu closes on an outside click), WM_NULL after.
  SetForegroundWindow(hwnd);
  const chosen = TrackPopupMenuEx(menu, TPM_RIGHTBUTTON | TPM_NONOTIFY | TPM_RETURNCMD, x, y, hwnd, 0n);
  PostMessageW(hwnd, WM_NULL, 0n, 0n);
  DestroyMenu(menu);
  if (chosen > 0) post({ type: "menu-item", id: items[chosen - 1]!.id, button: "left", bounds: null, error: 0, hwnd: "" });
}

function click(type: "click" | "double-click", button: "left" | "right" | "middle"): void {
  post({ type, id: "", button, bounds: bounds(), error: 0, hwnd: "" });
}

const wndproc = new FfiCallback({ arguments: ["pointer", "uint32", "uint64", "int64"], return: "int64" },
  (window: bigint, message: number, wParam: bigint, lParam: bigint): bigint => {
    if (message === WM_TRAY) {
      const event = loWord(BigInt.asUintN(64, lParam));
      const x = signedWord(loWord(wParam)), y = signedWord(hiWord(wParam));
      if (event === WM_LBUTTONUP) {
        click("click", "left");
        if (data.menuOnLeftClick) showMenu(x, y);
      } else if (event === WM_LBUTTONDBLCLK) click("double-click", "left");
      else if (event === WM_RBUTTONUP) click("click", "right");
      else if (event === WM_RBUTTONDBLCLK) click("double-click", "right");
      else if (event === WM_MBUTTONUP) click("click", "middle");
      else if (event === WM_MBUTTONDBLCLK) click("double-click", "middle");
      else if (event === WM_CONTEXTMENU) showMenu(x, y);
      return 0n;
    }
    if (message === taskbarCreated && taskbarCreated !== 0) {
      Shell_NotifyIconW(NOTIFY_ICON_MESSAGE.NIM_DELETE, iconData(0));
      // a taskbar that has only just started may not answer yet; this thread has nothing else to do meanwhile
      let error = add();
      for (let attempt = 0; error !== 0 && attempt < 5; attempt++) { sleepSync(1000); error = add(); }
      post({ type: "restored", id: "", button: "left", bounds: null, error, hwnd: "" });
      return 0n;
    }
    if (message === WM_UPDATE) {
      post({ type: "updated", id: "", button: "left", bounds: null, error: update(decodeUpdate(toBuffer(BigInt.asUintN(64, lParam), Number(wParam), false))), hwnd: "" });
      return 0n;
    }
    if (message === WM_CLOSE) {
      Shell_NotifyIconW(NOTIFY_ICON_MESSAGE.NIM_DELETE, iconData(0));
      DestroyWindow(window);
      return 0n;
    }
    if (message === WM_DESTROY) {
      PostQuitMessage(0);
      return 0n;
    }
    return DefWindowProcW(window, message, wParam, lParam);
  });

// A class keeps the window procedure it was registered with, and each of these threads has its own.
const className = wide("LithLapisTray" + String(wndproc.pointer));

/** The Win32 error, else 0. */
function register(): number {
  const wc = new Uint8Array(WNDCLASSEXW.size);
  writeU32(wc, WNDCLASSEXW.fields.cbSize.offset, WNDCLASSEXW.size);
  writePointer(wc, WNDCLASSEXW.fields.lpfnWndProc.offset, wndproc.pointer);
  writePointer(wc, WNDCLASSEXW.fields.hInstance.offset, instance);
  // RegisterClassExW copies the name into the atom table; the block only has to live for the call.
  const name = NativeBlock.of(className);
  writePointer(wc, WNDCLASSEXW.fields.lpszClassName.offset, name.address);
  const atom = RegisterClassExW(wc);
  const error = atom === 0 ? lastError() || -1 : 0;
  name.free();
  return error;
}
const registerError = register();

function start(): number {
  if (registerError !== 0) return registerError;
  icon = loadIcon(data.icon);
  if (icon === 0n) return lastError() || -1;
  hwnd = CreateWindowExW(0, className, wide(data.tooltip), 0, 0, 0, 0, 0, 0n, 0n, instance, 0n);
  if (hwnd === 0n) return lastError() || -1;
  return add();
}

/** One icon from its start to its end. */
function run(): void {
  hwnd = 0n;
  const error = start();
  post({ type: "ready", id: "", button: "left", bounds: null, error, hwnd: String(hwnd) });
  if (hwnd !== 0n) {
    if (error !== 0) DestroyWindow(hwnd); // its WM_DESTROY ends the loop below
    const msg = new Uint8Array(MSG.size);
    while (GetMessageW(msg, 0n, 0, 0) > 0) {
      TranslateMessage(msg);
      DispatchMessageW(msg);
    }
  }
  if (icon !== 0n) DestroyIcon(icon);
  icon = 0n;
}

port.on("message", (value) => {
  data = value as TrayThreadData;
  run();
  post({ type: "closed", id: "", button: "left", bounds: null, error: 0, hwnd: "" });
});
