// Win32 static DLL exports through the generated P/Invoke projection (`lith bindgen winmd` over the real
// Windows.Win32.winmd) in a lith-built Windows program, on the real system DLLs through lith:ffi (LoadLibraryExW /
// GetProcAddress): SHGetKnownFolderPath and a CredWriteW / CredReadW / CredDeleteW round trip.
// argv: `folder` prints LOCALAPPDATA=<path>; `cred write <target> <secret>` / `cred read <target>` / `cred delete <target>`.
import { toBuffer } from "lith:ffi";
import { argv } from "lith:process";
import {
  CREDENTIALW, CRED_PERSIST_LOCAL_MACHINE, CRED_TYPE_GENERIC, CoTaskMemFree, CredDeleteW, CredFree, CredReadW, CredWriteW,
  FOLDERID_LocalAppData, GlobalAlloc, GlobalFree, SHGetKnownFolderPath,
} from "./src/gen/windows.gen.js";

const F = CREDENTIALW.fields;
const GPTR = 0x40; // GMEM_FIXED | GMEM_ZEROINIT: the pointer is the address

/** Native memory the program owns (zeroed): its address and a live view of it. */
function native(size: number): { address: bigint; view: Uint8Array } {
  const address = GlobalAlloc(GPTR, BigInt(size));
  if (address === 0n) throw new Error("GlobalAlloc failed");
  return { address, view: toBuffer(address, size, false) };
}

function wide(text: string): { address: bigint; view: Uint8Array } {
  const m = native((text.length + 1) * 2);
  const dv = new DataView(m.view.buffer, m.view.byteOffset, m.view.byteLength);
  for (let i = 0; i < text.length; i++) dv.setUint16(i * 2, text.charCodeAt(i), true);
  return m;
}

function readWide(address: bigint): string {
  let out = "";
  for (let at = 0; ; at += 2) {
    const unit = new DataView(toBuffer(address + BigInt(at), 2, true).buffer).getUint16(0, true);
    if (unit === 0) return out;
    out += String.fromCharCode(unit);
  }
}

const mode = argv[2];
if (mode === "folder") {
  const out = native(8);
  const hr = SHGetKnownFolderPath(FOLDERID_LocalAppData, 0, 0n, out.address);
  if (hr !== 0) throw new Error("SHGetKnownFolderPath: HRESULT 0x" + (hr >>> 0).toString(16));
  const path = new DataView(out.view.buffer, out.view.byteOffset, 8).getBigUint64(0, true);
  console.log("LOCALAPPDATA=" + readWide(path));
  CoTaskMemFree(path);
  GlobalFree(out.address);
} else if (mode === "cred" && argv[3] === "write") {
  const target = wide(argv[4] ?? "");
  const secret = argv[5] ?? "";
  const blob = native(secret.length * 2);
  const bv = new DataView(blob.view.buffer, blob.view.byteOffset, blob.view.byteLength);
  for (let i = 0; i < secret.length; i++) bv.setUint16(i * 2, secret.charCodeAt(i), true);
  const cred = native(CREDENTIALW.size);
  const dv = new DataView(cred.view.buffer, cred.view.byteOffset, cred.view.byteLength);
  dv.setUint32(F.Type.offset, CRED_TYPE_GENERIC, true);
  dv.setBigUint64(F.TargetName.offset, target.address, true);
  dv.setUint32(F.CredentialBlobSize.offset, secret.length * 2, true);
  dv.setBigUint64(F.CredentialBlob.offset, blob.address, true);
  dv.setUint32(F.Persist.offset, CRED_PERSIST_LOCAL_MACHINE, true);
  const ok = CredWriteW(cred.address, 0);
  for (const m of [cred, blob, target]) GlobalFree(m.address);
  if (ok === 0) throw new Error("CredWriteW failed");
  console.log("CRED_WRITTEN");
} else if (mode === "cred" && argv[3] === "read") {
  const target = wide(argv[4] ?? "");
  const out = native(8);
  const ok = CredReadW(target.address, CRED_TYPE_GENERIC, 0, out.address);
  if (ok === 0) {
    console.log("CRED_MISSING");
  } else {
    const credAddress = new DataView(out.view.buffer, out.view.byteOffset, 8).getBigUint64(0, true);
    const cred = new DataView(toBuffer(credAddress, CREDENTIALW.size, true).buffer);
    const size = cred.getUint32(F.CredentialBlobSize.offset, true);
    const blobAddress = cred.getBigUint64(F.CredentialBlob.offset, true);
    const bytes = new DataView(toBuffer(blobAddress, size, true).buffer);
    let secret = "";
    for (let i = 0; i < size; i += 2) secret += String.fromCharCode(bytes.getUint16(i, true));
    console.log("CRED_SECRET=" + secret);
    CredFree(credAddress);
  }
  GlobalFree(out.address);
  GlobalFree(target.address);
} else if (mode === "cred" && argv[3] === "delete") {
  const target = wide(argv[4] ?? "");
  console.log(CredDeleteW(target.address, CRED_TYPE_GENERIC, 0) === 0 ? "CRED_DELETE_FAILED" : "CRED_DELETED");
  GlobalFree(target.address);
} else {
  console.log("usage: folder | cred write <target> <secret> | cred read <target> | cred delete <target>");
  throw new Error("usage");
}
