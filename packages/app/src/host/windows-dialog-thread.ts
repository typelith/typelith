// Worker thread for @lapisui/app/dialog on Windows: displays a native Win32 TaskDialogIndirect modal dialog
// without blocking the main JS event loop. The parent thread activates a ComCtl32 v6 activation context
// before spawning this worker so COMCTL32.dll v6 (TaskDialogIndirect) is bound cleanly even without an embedded manifest.
import { parentPort, workerData } from "lith:worker";
import { NativeBlock, readI32, wide, writePointer, writeU32 } from "@typelith/bindgen-windows/win32";
import {
  TASKDIALOGCONFIG, TASKDIALOG_COMMON_BUTTON_FLAGS, TaskDialogIndirect,
} from "../gen/dialog/windows.gen.js";

const IDOK = 1;
const TDF_ALLOW_DIALOG_CANCELLATION = 0x0008;

const port = parentPort!;
const data = workerData as { kind: "alert" | "confirm"; title: string; message: string };

const titleBlock = NativeBlock.of(wide(data.title));
const contentBlock = NativeBlock.of(wide(data.message));
try {
  const cfg = new Uint8Array(TASKDIALOGCONFIG.size);
  const f = TASKDIALOGCONFIG.fields;
  writeU32(cfg, f.cbSize.offset, TASKDIALOGCONFIG.size);
  writeU32(cfg, f.dwFlags.offset, TDF_ALLOW_DIALOG_CANCELLATION);
  const buttons = data.kind === "confirm"
    ? (TASKDIALOG_COMMON_BUTTON_FLAGS.TDCBF_OK_BUTTON | TASKDIALOG_COMMON_BUTTON_FLAGS.TDCBF_CANCEL_BUTTON)
    : TASKDIALOG_COMMON_BUTTON_FLAGS.TDCBF_OK_BUTTON;
  writeU32(cfg, f.dwCommonButtons.offset, buttons);
  writePointer(cfg, f.pszWindowTitle.offset, titleBlock.address);
  writePointer(cfg, f.pszContent.offset, contentBlock.address);

  const buttonOut = new Uint8Array(4);
  const hr = TaskDialogIndirect(cfg, buttonOut, 0n, 0n);
  if (hr < 0) {
    port.postMessage({ ok: false, hr, accepted: false });
  } else {
    const pressed = readI32(buttonOut, 0);
    port.postMessage({ ok: true, hr: 0, accepted: pressed === IDOK });
  }
} finally {
  titleBlock.free();
  contentBlock.free();
}
port.close();
