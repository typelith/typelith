// The program allocator object (crates/lith-runtime/allocator/system.c): every Node-host tool, test and the checkout toolchain compile it
// the same way, so the flags live here (it used to be spelled out at nine call sites).
import { execFileSync } from "node:child_process";

/** Compiles `source` (system.c) with `clang` into the object file `out`; throws when clang fails. */
export function compileAllocator(clang, source, out, flags = []) {
  // clang rejects -fPIC for the windows-msvc target (code there is position independent already)
  execFileSync(clang, [...flags, "-O2", ...(process.platform === "win32" ? ["-fms-runtime-lib=dll"] : ["-fPIC"]), "-c", source, "-o", out]);
}
