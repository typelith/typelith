# FFI Lowering: Static C dlopen, Struct By-Value, FfiCallback & fromPointer

```ts
// @proves: packages/std/macros/ffi.ts + hir/ffi-sig + m5-ffi lower compile-time constant dlopen, C struct by-value tuples, FfiCallback and fromPointer into specialized C ABI call sites and callback trampolines in LLVM IR.
// @lib: lith
// @hir-require: __ffiArgStruct
// @hir-require: __ffiFnPointer
// @ll-scope: unit
// @ll-require: int32({int32:int32},int32)
// @ll-require: lith_ffi_callback_open
// @ll-require: lith_ffi_enter_pointer

import { dlopen, FfiCallback, fromPointer } from "lith:ffi";

const Point = { struct: ["int32", "int32"] } as const;

export function bindNative(libPath: string, fnPtr: bigint): number {
  const { lib, functions } = dlopen(libPath, {
    add_pts: { arguments: [Point, "int32"], return: "int32" },
  });
  const cb = new FfiCallback({ arguments: ["int32"], return: "int32" }, (x: number) => x + 1);
  const direct = fromPointer(fnPtr, { arguments: ["int32", "double"], return: "double" });
  const res = functions.add_pts([1, 2], 3) + Math.trunc(direct(4, 1.5)) + Number(cb.pointer !== 0n);
  cb.close();
  lib.close();
  return res;
}
```
