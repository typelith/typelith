// STA worker for @lapisui/share on Windows: invokes WinRT DataTransferManager through the desktop
// COM interop interface IDataTransferManagerInterop (GetForWindow + ShowShareUIForWindow), using the exact
// IIDs and vtable slots projected by `lith bindgen winmd` into ../gen/windows-winrt.winrt.gen.ts and Win32
// activation/window APIs in ../gen/windows.gen.ts.
// The thread serves one request after the other with the same callbacks and window class; the main side keeps it (windows.ts).
import { sleepSync } from "lith:process";
import { parentPort } from "lith:worker";
import { FfiCallback, fromPointer, toBuffer } from "lith:ffi";
import { NativeBlock, guid, lastError, readPointer, wide, writePointer, writeU32 } from "@typelith/bindgen-windows/win32";
import {
  CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, GetModuleHandleW, GetTickCount64, MSG,
  PeekMessageW, RegisterClassExW, RoGetActivationFactory, RoInitialize, SetForegroundWindow,
  ShowWindow, TranslateMessage, WNDCLASSEXW, WindowsCreateString, WindowsDeleteString,
} from "../gen/windows.gen.js";
import { WINRT_MEMBERS } from "../gen/windows-winrt.winrt.gen.js";

export interface ShareRequestData {
  readonly title: string;
  readonly text?: string;
  readonly url?: string;
}

const RO_INIT_SINGLETHREADED = 0;
const WS_POPUP = 0x80000000;
const WS_EX_TOOLWINDOW = 0x00000080;
const SW_SHOWNA = 8;
const PM_REMOVE = 1;
const S_OK = 0;
const E_NOINTERFACE = -2147467262; // 0x80004002

const IID_IUNKNOWN = guid("{00000000-0000-0000-C000-000000000046}");
const IID_IDATA_TRANSFER_MANAGER_INTEROP = guid("{3A3DCD6C-3EAB-43DC-BCDE-45671CE800C8}");

const M_ADD_REQ = WINRT_MEMBERS["share:DataTransferManager.onDataRequested"]!;
const M_REM_REQ = WINRT_MEMBERS["share:DataTransferManager.offDataRequested"]!;
const M_GET_REQ = WINRT_MEMBERS["share:DataRequestedEventArgs.getRequest"]!;
const M_GET_DATA = WINRT_MEMBERS["share:DataRequest.getData"]!;
const M_GET_DEF = WINRT_MEMBERS["share:DataRequest.getDeferral"]!;
const M_DEF_COMPLETE = WINRT_MEMBERS["share:DataRequestDeferral.complete"]!;
const M_GET_PROPS = WINRT_MEMBERS["share:DataPackage.getProperties"]!;
const M_SET_TEXT = WINRT_MEMBERS["share:DataPackage.setText"]!;
const M_SET_WEBLINK = WINRT_MEMBERS["share:DataPackage.setWebLink"]!;
const M_SET_TITLE = WINRT_MEMBERS["share:DataPackagePropertySet.setTitle"]!;
const M_CREATE_URI = WINRT_MEMBERS["share:Uri.createUri"]!;

const IID_DTM = guid(M_ADD_REQ.iid);
const IID_DP2 = guid(M_SET_WEBLINK.iid);
const IID_URI_FACTORY = guid(M_CREATE_URI.iid);
const IID_HANDLER = guid((M_ADD_REQ.params[0] as { delegate: string }).delegate);

function guidEquals(ptr: bigint, target: Uint8Array): boolean {
  const got = toBuffer(ptr, 16);
  for (let i = 0; i < 16; i++) if (got[i] !== target[i]) return false;
  return true;
}

function vslot(obj: bigint, slot: number): bigint {
  const vt = readPointer(toBuffer(obj, 8), 0);
  return readPointer(toBuffer(vt + BigInt(slot * 8), 8), 0);
}

function release(obj: bigint): void {
  if (obj === 0n) return;
  fromPointer(vslot(obj, 2), { arguments: ["pointer"], return: "uint32" } as const)(obj);
}

function hstring(text: string): bigint {
  const out = new Uint8Array(8);
  const hr = WindowsCreateString(wide(text), text.length, out);
  if (hr < 0) throw new Error("WindowsCreateString failed: 0x" + (hr >>> 0).toString(16));
  return readPointer(out, 0);
}

function withHString<T>(text: string, fn: (hs: bigint) => T): T {
  const hs = hstring(text);
  try { return fn(hs); } finally { WindowsDeleteString(hs); }
}

function check(hr: number, call: string): void {
  if (hr < 0) throw new Error(call + " failed: 0x" + (hr >>> 0).toString(16));
}

const port = parentPort!;
const initHr = RoInitialize(RO_INIT_SINGLETHREADED); // until the process ends

const wndproc = new FfiCallback({ arguments: ["pointer", "uint32", "uint64", "int64"], return: "int64" },
  (w: bigint, m: number, wp: bigint, lp: bigint): bigint => DefWindowProcW(w, m, wp, lp));

interface ShareAttempt {
  readonly req: ShareRequestData;
  dataRequested: boolean;
  delegateError: string;
}

interface ComShareHandler {
  readonly address: bigint;
  refCount: number;
  active: ShareAttempt | null;
  retired: boolean;
  destroy(): void;
}

// Do not advertise IAgileObject so COM always marshals Invoke/Release onto this STA thread (FfiCallback is thread-affine).
// Only destroy raw COM vtable / FfiCallbacks once refCount === 0 (never freeing while Windows shell still holds a ref on timeout).
function createShareHandler(): ComShareHandler {
  const vtblBlock = NativeBlock.alloc(32);
  const objBlock = NativeBlock.alloc(8);
  let destroyed = false;
  const state: ComShareHandler = {
    address: objBlock.address,
    refCount: 1,
    active: null,
    retired: false,
    destroy() {
      if (destroyed) return;
      destroyed = true;
      cbQI.close();
      cbAddRef.close();
      cbRelease.close();
      cbInvoke.close();
      objBlock.free();
      vtblBlock.free();
    },
  };
  const cbQI = new FfiCallback({ arguments: ["pointer", "pointer", "pointer"], return: "int32" },
    (self: bigint, riid: bigint, ppv: bigint): number => {
      if (guidEquals(riid, IID_IUNKNOWN) || guidEquals(riid, IID_HANDLER)) {
        state.refCount++;
        writePointer(toBuffer(ppv, 8, false), 0, self);
        return S_OK;
      }
      writePointer(toBuffer(ppv, 8, false), 0, 0n);
      return E_NOINTERFACE;
    });
  const cbAddRef = new FfiCallback({ arguments: ["pointer"], return: "uint32" }, (): number => ++state.refCount);
  const cbRelease = new FfiCallback({ arguments: ["pointer"], return: "uint32" }, (): number => {
    const next = state.refCount > 0 ? --state.refCount : 0;
    if (next === 0) state.destroy();
    return next;
  });
  const cbInvoke = new FfiCallback({ arguments: ["pointer", "pointer", "pointer"], return: "int32" },
    (_self: bigint, _sender: bigint, args: bigint): number => {
      const attempt = state.active;
      if (attempt === null || state.retired) return S_OK;
      const req = attempt.req;
      let dataReq = 0n, deferral = 0n, pkg = 0n, props = 0n, pkg2 = 0n, uriFactory = 0n, uri = 0n;
      try {
        const out = new Uint8Array(8);
        check(fromPointer(vslot(args, M_GET_REQ.slot), { arguments: ["pointer", "pointer"], return: "int32" } as const)(args, out), "GetRequest");
        dataReq = readPointer(out, 0);
        if (fromPointer(vslot(dataReq, M_GET_DEF.slot), { arguments: ["pointer", "pointer"], return: "int32" } as const)(dataReq, out) >= 0) {
          deferral = readPointer(out, 0);
        }
        check(fromPointer(vslot(dataReq, M_GET_DATA.slot), { arguments: ["pointer", "pointer"], return: "int32" } as const)(dataReq, out), "GetData");
        pkg = readPointer(out, 0);
        check(fromPointer(vslot(pkg, M_GET_PROPS.slot), { arguments: ["pointer", "pointer"], return: "int32" } as const)(pkg, out), "GetProperties");
        props = readPointer(out, 0);
        withHString(req.title || "Share", (hs) =>
          check(fromPointer(vslot(props, M_SET_TITLE.slot), { arguments: ["pointer", "pointer"], return: "int32" } as const)(props, hs), "SetTitle"));
        if (req.text) {
          withHString(req.text, (hs) =>
            check(fromPointer(vslot(pkg, M_SET_TEXT.slot), { arguments: ["pointer", "pointer"], return: "int32" } as const)(pkg, hs), "SetText"));
        }
        if (req.url) {
          check(withHString("Windows.Foundation.Uri", (hs) => RoGetActivationFactory(hs, IID_URI_FACTORY, out)), "RoGetActivationFactory(Uri)");
          uriFactory = readPointer(out, 0);
          check(withHString(req.url, (hs) =>
            fromPointer(vslot(uriFactory, M_CREATE_URI.slot), { arguments: ["pointer", "pointer", "pointer"], return: "int32" } as const)(uriFactory, hs, out),
          ), "CreateUri");
          uri = readPointer(out, 0);
          check(fromPointer(vslot(pkg, 0), { arguments: ["pointer", "pointer", "pointer"], return: "int32" } as const)(pkg, IID_DP2, out), "QueryInterface(DataPackage2)");
          pkg2 = readPointer(out, 0);
          check(fromPointer(vslot(pkg2, M_SET_WEBLINK.slot), { arguments: ["pointer", "pointer"], return: "int32" } as const)(pkg2, uri), "SetWebLink");
        }
        attempt.dataRequested = true;
      } catch (e) {
        attempt.delegateError = e instanceof Error ? e.message : String(e);
      } finally {
        if (deferral !== 0n) fromPointer(vslot(deferral, M_DEF_COMPLETE.slot), { arguments: ["pointer"], return: "int32" } as const)(deferral);
        for (const h of [uri, uriFactory, pkg2, props, pkg, deferral, dataReq]) release(h);
      }
      return S_OK;
    });

  writePointer(vtblBlock.view(), 0, cbQI.pointer);
  writePointer(vtblBlock.view(), 8, cbAddRef.pointer);
  writePointer(vtblBlock.view(), 16, cbRelease.pointer);
  writePointer(vtblBlock.view(), 24, cbInvoke.pointer);
  writePointer(objBlock.view(), 0, vtblBlock.address);
  return state;
}

let reusableHandler: ComShareHandler | null = createShareHandler();

const instance = GetModuleHandleW(0n);
// A class keeps the window procedure it was registered with: one of an earlier thread of this process has a name of its own.
const className = wide("LithLapisShareHost" + String(wndproc.pointer));
let registerError = 0;
{
  const wc = new Uint8Array(WNDCLASSEXW.size);
  writeU32(wc, WNDCLASSEXW.fields.cbSize.offset, WNDCLASSEXW.size);
  writePointer(wc, WNDCLASSEXW.fields.lpfnWndProc.offset, wndproc.pointer);
  writePointer(wc, WNDCLASSEXW.fields.hInstance.offset, instance);
  const nameBlock = NativeBlock.of(className);
  writePointer(wc, WNDCLASSEXW.fields.lpszClassName.offset, nameBlock.address);
  if (RegisterClassExW(wc) === 0) registerError = lastError() || -1;
  nameBlock.free();
}

function pumpSta(ms: bigint, done?: () => boolean): void {
  const msg = new Uint8Array(MSG.size), end = GetTickCount64() + ms;
  while (GetTickCount64() < end) {
    while (PeekMessageW(msg, 0n, 0, 0, PM_REMOVE) !== 0) { TranslateMessage(msg); DispatchMessageW(msg); }
    if (done?.()) break;
    sleepSync(10);
  }
}

function share(req: ShareRequestData): { ok: boolean; dataRequested?: boolean; error?: string } {
  let hwnd = 0n, interop = 0n, dtm = 0n, token = 0n;
  const attempt: ShareAttempt = { req, dataRequested: false, delegateError: "" };
  const handler = reusableHandler ??= createShareHandler();
  handler.active = attempt;
  try {
    check(initHr, "RoInitialize");
    if (registerError !== 0) throw new Error("RegisterClassExW failed: " + String(registerError));
    hwnd = CreateWindowExW(WS_EX_TOOLWINDOW, className, wide(req.title || "Share"), WS_POPUP, 0, 0, 1, 1, 0n, 0n, instance, 0n);
    if (hwnd === 0n) throw new Error("CreateWindowExW failed: " + String(lastError()));
    ShowWindow(hwnd, SW_SHOWNA);
    SetForegroundWindow(hwnd);

    const out = new Uint8Array(8), tokOut = new Uint8Array(8);
    check(withHString("Windows.ApplicationModel.DataTransfer.DataTransferManager", (hs) =>
      RoGetActivationFactory(hs, IID_IDATA_TRANSFER_MANAGER_INTEROP, out)), "RoGetActivationFactory(DataTransferManager)");
    interop = readPointer(out, 0);
    check(fromPointer(vslot(interop, 3), { arguments: ["pointer", "pointer", "pointer", "pointer"], return: "int32" } as const)(
      interop, hwnd, IID_DTM, out), "IDataTransferManagerInterop::GetForWindow");
    dtm = readPointer(out, 0);
    check(fromPointer(vslot(dtm, M_ADD_REQ.slot), { arguments: ["pointer", "pointer", "pointer"], return: "int32" } as const)(
      dtm, handler.address, tokOut), "IDataTransferManager::add_DataRequested");
    token = readPointer(tokOut, 0);
    check(fromPointer(vslot(interop, 4), { arguments: ["pointer", "pointer"], return: "int32" } as const)(interop, hwnd),
      "IDataTransferManagerInterop::ShowShareUIForWindow");

    pumpSta(2500n, () => attempt.dataRequested || attempt.delegateError.length > 0);
    if (attempt.delegateError) throw new Error(attempt.delegateError);
    return { ok: true, dataRequested: attempt.dataRequested };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  } finally {
    if (dtm !== 0n && token !== 0n) {
      fromPointer(vslot(dtm, M_REM_REQ.slot), { arguments: ["pointer", "int64"], return: "int32" } as const)(dtm, token);
    }
    release(dtm);
    release(interop);
    pumpSta(150n);
    handler.active = null;
    if (handler.refCount > 1) {
      handler.retired = true;
      reusableHandler = null;
      if (--handler.refCount === 0) handler.destroy();
    }
    if (hwnd !== 0n) DestroyWindow(hwnd);
  }
}

port.on("message", (v) => {
  port.postMessage(share(v as ShareRequestData));
});
