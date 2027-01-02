// STA worker for @lapisui/share on Windows: invokes WinRT DataTransferManager through the desktop
// COM interop interface IDataTransferManagerInterop (GetForWindow + ShowShareUIForWindow) over
// `lith:ffi` wincom/winrt classes generated into ../gen/windows-com.gen.ts and ../gen/windows-winrt.gen.ts.
// The thread serves one request after the other with the same window class; the main side keeps it (windows.ts).
import { parentPort } from "lith:worker";
import { FfiCallback, wincom, winrt } from "lith:ffi";
import { NativeBlock, guid, lastError, readPointer, wide, writePointer, writeU32 } from "@typelith/bindgen-windows/win32";
import {
  CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, GetModuleHandleW, GetTickCount64, MSG,
  PeekMessageW, RegisterClassExW, RoGetActivationFactory, RoInitialize, SetForegroundWindow,
  ShowWindow, TranslateMessage, WNDCLASSEXW, WindowsCreateString, WindowsDeleteString,
} from "../gen/windows.gen.js";
import { IDataTransferManagerInterop } from "../gen/windows-com.gen.js";
import {
  DataRequestedEventArgs, DataTransferManager, Uri, type DataRequestDeferral,
} from "../gen/windows-winrt.gen.js";

export interface ShareRequestData {
  readonly title: string;
  readonly text?: string;
  readonly url?: string;
}

export interface ShareThreadReply {
  readonly ok: boolean;
  readonly dataRequested?: boolean;
  readonly error?: string;
}

const RO_INIT_SINGLETHREADED = 0;
const WS_POPUP = 0x80000000;
const WS_EX_TOOLWINDOW = 0x00000080;
const SW_SHOWNA = 8;
const PM_REMOVE = 1;

const IID_IDATA_TRANSFER_MANAGER_INTEROP = guid("{3A3DCD6C-3EAB-43DC-BCDE-45671CE800C8}");
const IID_IDATA_TRANSFER_MANAGER = "a5caee9b-8708-49d1-8d36-67d25a8da00c";

function withHString<T>(text: string, fn: (hs: bigint) => T): T {
  const out = new Uint8Array(8);
  const hr = WindowsCreateString(wide(text), text.length, out);
  if (hr < 0) throw new Error("WindowsCreateString failed: 0x" + (hr >>> 0).toString(16));
  const hs = readPointer(out, 0);
  try { return fn(hs); } finally { WindowsDeleteString(hs); }
}

const port = parentPort!;
const initHr = RoInitialize(RO_INIT_SINGLETHREADED); // until the process ends

const wndproc = new FfiCallback({ arguments: ["pointer", "uint32", "uint64", "int64"], return: "int64" },
  (w: bigint, m: number, wp: bigint, lp: bigint): bigint => DefWindowProcW(w, m, wp, lp));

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

async function pumpSta(ms: bigint, done?: () => boolean): Promise<void> {
  const msg = new Uint8Array(MSG.size), end = GetTickCount64() + ms;
  while (GetTickCount64() < end) {
    while (PeekMessageW(msg, 0n, 0, 0, PM_REMOVE) !== 0) {
      TranslateMessage(msg);
      DispatchMessageW(msg);
    }
    if (done?.()) break;
    // Yield to the worker's JS event loop so WinRT DataRequested callbacks posted from COM can run.
    await new Promise<void>(resolve => setTimeout(() => resolve(), 10));
  }
}

async function share(req: ShareRequestData): Promise<ShareThreadReply> {
  let hwnd = 0n;
  let dataRequested = false;
  let delegateError = "";
  try {
    if (initHr < 0) throw new Error("RoInitialize failed: 0x" + (initHr >>> 0).toString(16));
    if (registerError !== 0) throw new Error("RegisterClassExW failed: " + String(registerError));
    hwnd = CreateWindowExW(WS_EX_TOOLWINDOW, className, wide(req.title || "Share"), WS_POPUP, 0, 0, 1, 1, 0n, 0n, instance, 0n);
    if (hwnd === 0n) throw new Error("CreateWindowExW failed: " + String(lastError()));
    ShowWindow(hwnd, SW_SHOWNA);
    // Without the foreground Windows shows no sheet and asks for nothing. With it the first sheet after a start of Windows can take seconds.
    const patience = SetForegroundWindow(hwnd) === 0 ? 2500n : 15_000n;

    const out = new Uint8Array(8);
    const hr = withHString("Windows.ApplicationModel.DataTransfer.DataTransferManager", hs =>
      RoGetActivationFactory(hs, IID_IDATA_TRANSFER_MANAGER_INTEROP, out));
    if (hr < 0) throw new Error("RoGetActivationFactory(DataTransferManager) failed: 0x" + (hr >>> 0).toString(16));
    using interopRaw = wincom.fromPointer("IUnknown", readPointer(out, 0), { owned: true });
    if (interopRaw === null) throw new Error("RoGetActivationFactory(DataTransferManager) returned null");
    using interop = IDataTransferManagerInterop.from(interopRaw);

    const dtmPtr = interop.getForWindow(hwnd, IID_IDATA_TRANSFER_MANAGER);
    using dtmRaw = winrt.fromPointer("Windows.ApplicationModel.DataTransfer.DataTransferManager", dtmPtr, { owned: true });
    if (dtmRaw === null) throw new Error("IDataTransferManagerInterop::GetForWindow returned null");
    using dtm = new DataTransferManager(dtmRaw);

    using _sub = dtm.onDataRequested((sender, args) => {
      sender?.close();
      using ev = DataRequestedEventArgs.$of(args);
      if (ev === null || dataRequested) return;
      let deferral: DataRequestDeferral | null = null;
      try {
        using dataReq = ev.request;
        if (dataReq === null) throw new Error("DataRequestedEventArgs.request returned null");
        try { deferral = dataReq.getDeferral(); } catch { /* best-effort */ }
        using pkg = dataReq.data;
        if (pkg === null) throw new Error("DataRequest.data returned null");
        using props = pkg.properties;
        if (props === null) throw new Error("DataPackage.properties returned null");
        props.title = req.title || "Share";
        if (req.text) pkg.setText(req.text);
        if (req.url) {
          using uri = Uri.createUri(req.url);
          pkg.setWebLink(uri);
        }
        dataRequested = true;
      } catch (e) {
        delegateError = e instanceof Error ? e.message : String(e);
      } finally {
        deferral?.complete();
        deferral?.close();
      }
    });

    interop.showShareUIForWindow(hwnd);
    await pumpSta(patience, () => dataRequested || delegateError.length > 0);
    if (delegateError) throw new Error(delegateError);
    return { ok: true, dataRequested };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  } finally {
    if (hwnd !== 0n) {
      await pumpSta(150n);
      DestroyWindow(hwnd);
    }
  }
}

port.on("message", v => {
  void share(v as ShareRequestData).then(reply => port.postMessage(reply));
});
