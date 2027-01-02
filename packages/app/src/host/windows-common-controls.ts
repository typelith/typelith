// Version 6 of COMCTL32.dll, which has TaskDialogIndirect, for the thread that imports this: Windows takes version 5 unless a manifest says
// otherwise, and a program of ours has none. Import it before the bindings, which load the library.
import { unlinkSync, writeFileSync } from "lith:fs";
import { NativeBlock, fromWide, lastError, readPointer, wide, writePointer, writeU32 } from "@typelith/bindgen-windows/win32";
import { ACTCTXW, ActivateActCtx, CreateActCtxW, DeactivateActCtx, GetTempPathW, ReleaseActCtx } from "../gen/windows.gen.js";

const INVALID_HANDLE_VALUE = (1n << 64n) - 1n;
const MANIFEST = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<assembly xmlns="urn:schemas-microsoft-com:asm.v1" manifestVersion="1.0">
  <dependency>
    <dependentAssembly>
      <assemblyIdentity type="win32" name="Microsoft.Windows.Common-Controls" version="6.0.0.0" processorArchitecture="*" publicKeyToken="6595b64144ccf1df" language="*"/>
    </dependentAssembly>
  </dependency>
</assembly>`;

/** What the manifest says, which Windows reads from a file. */
function create(): bigint {
  const buffer = new Uint8Array(32768 * 2), length = GetTempPathW(32768, buffer);
  const path = (length > 0 ? fromWide(buffer, length) : "C:\\Windows\\Temp").replace(/\\+$/, "") + "\\lith-comctl6-" + crypto.randomUUID() + ".manifest";
  writeFileSync(path, MANIFEST);
  const source = NativeBlock.of(wide(path));
  try {
    const options = new Uint8Array(ACTCTXW.size);
    writeU32(options, ACTCTXW.fields.cbSize.offset, ACTCTXW.size);
    writePointer(options, ACTCTXW.fields.lpSource.offset, source.address);
    const made = CreateActCtxW(options);
    if (made === INVALID_HANDLE_VALUE) throw new Error("CreateActCtxW failed: error " + String(lastError()));
    return made;
  } finally {
    source.free();
    try { unlinkSync(path); } catch { /* a file in the directory for temporary ones */ }
  }
}

const context = create(), cookie = new Uint8Array(8);
if (ActivateActCtx(context, cookie) === 0) throw new Error("ActivateActCtx failed: error " + String(lastError()));
/** This thread is done with it. */
export function leave(): void {
  DeactivateActCtx(0, readPointer(cookie, 0));
  ReleaseActCtx(context);
}
