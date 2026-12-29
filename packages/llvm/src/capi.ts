// ffi bindings of the libLLVM C API (LLVM 23): the static signature table below is the only source (a compile-time constant table: on the native lith host each function compiles to a direct
// C call, packages/compiler/src/fe/passes/t2/t2-ffi.ts; tests in Node use the same table with node:ffi).
// Conventions:
// - Handles and `char *` returns are bigint (`Ptr`); `size_t` and `uint64` are bigint; `int` and `unsigned` are number.
// - Out parameters are passed as `buffer` (an 8-byte `Uint8Array`, see OutPtr); input bytes as `buffer`; NUL-terminated strings as `string`.
// - node:ffi silently ignores keys other than `arguments` / `return` (the result becomes undefined or the process crashes), so definitions are written only in this table.
import { dlopen } from "#ffi";
import type { DynamicLibrary, FfiDefinition, FfiFunctions } from "#ffi";

export type Ptr = bigint;

/** A `T *` out parameter: 8 bytes of storage; read `value` after the call. */
export class OutPtr {
  readonly cells: Uint32Array;
  readonly view: Uint8Array;
  constructor() {
    this.cells = new Uint32Array(2);
    this.view = new Uint8Array(this.cells.buffer);
  }
  /** Joins two little-endian 32-bit halves into a pointer. */
  get value(): Ptr {
    return BigInt(this.cells[0] as number) | (BigInt(this.cells[1] as number) << 32n);
  }
}

const P = "pointer";
const B = "buffer";
const S = "string";
const I = "int32";
const Z = "uint64";
const V = "void";

const LLVM_CAPI = {
  LLVMContextCreate: { arguments: [], return: P },
  LLVMContextDispose: { arguments: [P], return: V },
  LLVMDisposeMessage: { arguments: [P], return: V },
  LLVMCreateMemoryBufferWithMemoryRangeCopy: { arguments: [B, Z, S], return: P },
  LLVMGetBufferStart: { arguments: [P], return: P },
  LLVMGetBufferSize: { arguments: [P], return: Z },
  LLVMDisposeMemoryBuffer: { arguments: [P], return: V },
  LLVMGetErrorMessage: { arguments: [P], return: P },
  LLVMDisposeErrorMessage: { arguments: [P], return: V },
  LLVMParseIRInContext: { arguments: [P, P, B, B], return: I },
  LLVMParseBitcodeInContext2: { arguments: [P, P, B], return: I },
  LLVMDisposeModule: { arguments: [P], return: V },
  LLVMVerifyModule: { arguments: [P, I, B], return: I },
  LLVMWriteBitcodeToMemoryBuffer: { arguments: [P], return: P },
  LLVMLinkModules2: { arguments: [P, P], return: I },
  LLVMSetTarget: { arguments: [P, S], return: V },
  LLVMSetModuleDataLayout: { arguments: [P, P], return: V },
  LLVMGetFirstFunction: { arguments: [P], return: P },
  LLVMGetNextFunction: { arguments: [P], return: P },
  LLVMGetFirstGlobal: { arguments: [P], return: P },
  LLVMGetNextGlobal: { arguments: [P], return: P },
  LLVMIsDeclaration: { arguments: [P], return: I },
  LLVMSetLinkage: { arguments: [P, I], return: V },
  LLVMSetSection: { arguments: [P, S], return: V },
  LLVMGetOrInsertComdat: { arguments: [P, S], return: P },
  LLVMGetComdat: { arguments: [P], return: P },
  LLVMSetComdat: { arguments: [P, P], return: V },
  LLVMGetEnumAttributeKindForName: { arguments: [S, Z], return: I },
  LLVMGetEnumAttributeAtIndex: { arguments: [P, I, I], return: P },
  LLVMGetAttributeCountAtIndex: { arguments: [P, I], return: I },
  LLVMGetAttributesAtIndex: { arguments: [P, I, B], return: V },
  LLVMAddAttributeAtIndex: { arguments: [P, I, P], return: V },
  LLVMCountParams: { arguments: [P], return: I },
  LLVMGetLinkage: { arguments: [P], return: I },
  LLVMGetValueName2: { arguments: [P, B], return: P },
  LLVMSetModuleInlineAsm2: { arguments: [P, S, Z], return: V },
  LLVMIsGlobalConstant: { arguments: [P], return: I },
  LLVMSetInitializer: { arguments: [P, P], return: V },
  LLVMDeleteGlobal: { arguments: [P], return: V },
  LLVMGetFirstGlobalAlias: { arguments: [P], return: P },
  LLVMGetNextGlobalAlias: { arguments: [P], return: P },
  LLVMAliasGetAliasee: { arguments: [P], return: P },
  LLVMAliasSetAliasee: { arguments: [P, P], return: V },
  LLVMIsAGlobalAlias: { arguments: [P], return: P },
  LLVMIsAFunction: { arguments: [P], return: P },
  LLVMTypeOf: { arguments: [P], return: P },
  LLVMGetTypeKind: { arguments: [P], return: I },
  LLVMGetPointerAddressSpace: { arguments: [P], return: I },
  LLVMAddGlobal: { arguments: [P, P, S], return: P },
  LLVMGlobalGetValueType: { arguments: [P], return: P },
  LLVMAddFunction: { arguments: [P, S, P], return: P },
  LLVMReplaceAllUsesWith: { arguments: [P, P], return: V },
  LLVMDeleteFunction: { arguments: [P], return: V },
  LLVMSetValueName2: { arguments: [P, S, Z], return: V },
  LLVMGetFunctionCallConv: { arguments: [P], return: I },
  LLVMSetFunctionCallConv: { arguments: [P, I], return: V },
  LLVMGetDefaultTargetTriple: { arguments: [], return: P },
  LLVMGetHostCPUName: { arguments: [], return: P },
  LLVMGetHostCPUFeatures: { arguments: [], return: P },
  LLVMGetTargetFromTriple: { arguments: [S, B, B], return: I },
  LLVMCreateTargetMachine: { arguments: [P, S, S, S, I, I, I], return: P },
  LLVMDisposeTargetMachine: { arguments: [P], return: V },
  LLVMCreateTargetDataLayout: { arguments: [P], return: P },
  LLVMCopyStringRepOfTargetData: { arguments: [P], return: P },
  LLVMDisposeTargetData: { arguments: [P], return: V },
  LLVMTargetMachineEmitToMemoryBuffer: { arguments: [P, P, I, B, B], return: I },
  LLVMCreatePassBuilderOptions: { arguments: [], return: P },
  LLVMDisposePassBuilderOptions: { arguments: [P], return: V },
  LLVMRunPasses: { arguments: [P, S, P, P], return: P },
  // Target registration entries (initTargets of llvm.ts)
  LLVMInitializeAArch64TargetInfo: { arguments: [], return: V },
  LLVMInitializeAArch64Target: { arguments: [], return: V },
  LLVMInitializeAArch64TargetMC: { arguments: [], return: V },
  LLVMInitializeAArch64AsmPrinter: { arguments: [], return: V },
  LLVMInitializeAArch64AsmParser: { arguments: [], return: V },
  LLVMInitializeX86TargetInfo: { arguments: [], return: V },
  LLVMInitializeX86Target: { arguments: [], return: V },
  LLVMInitializeX86TargetMC: { arguments: [], return: V },
  LLVMInitializeX86AsmPrinter: { arguments: [], return: V },
  LLVMInitializeX86AsmParser: { arguments: [], return: V },
} as const satisfies { readonly [name: string]: FfiDefinition };

/** The bound C API (including target registration): parameter and result types of each function are derived from the signature table. */
export type Capi = FfiFunctions<typeof LLVM_CAPI>;

export interface LoadedCapi {
  readonly lib: DynamicLibrary;
  readonly api: Capi;
}

/** Opens libLLVM and binds the C API and the target registration entries. A missing symbol throws at once (a wrong version shows immediately). */
export function loadCapi(libraryPath: string): LoadedCapi {
  // libLLVM goes into the global namespace: it exports weak definitions, and dyld coalesces a later image's references to
  // them (the ORC remote shim, liblith_orc_remote) only across globally loaded images; RTLD_LOCAL fails that dlopen with
  // "Symbol not found ... Expected as weak-def export from some loaded dylib". Every other lith:ffi open stays local.
  const { lib, functions } = dlopen(libraryPath, LLVM_CAPI, { global: true });
  return { lib, api: functions };
}
