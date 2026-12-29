// LLVM seam: calls the C API of libLLVM directly through ffi. It is the only module of the driver that touches LLVM; the core does not touch ffi.
//
// Determinism: each module gets a new `LLVMContext` (repeated named struct types in one context are renamed, so output would depend on task order); the target machine is fixed to
// PIC + the default code model (clang's default for .ll input). Worker count and task order do not affect output.
// Ownership: `Module` and `TargetMachine` need an explicit `dispose()` and `Llvm` an explicit `close()`; byte results are copied out and no view of LLVM memory is kept.
// Each native object has one TS owner, which releases it once. Any use after that throws before native code, and `Llvm`
// refuses to close under a live owner. What a C call consumes (it does so on failure too) is not released here.
import { toBuffer, toString } from "#ffi";
import { loadCapi, OutPtr } from "./capi.ts";
import type { Capi, LoadedCapi, Ptr } from "./capi.ts";

export class LlvmError extends Error {}

/** Reads a non-null `char *` as a string: `toString` gives null only for 0n, and these pointers are non-null by the C API contract, so null means a broken contract and throws instead of reading as empty. */
function cString(pointer: Ptr): string {
  const text = toString(pointer);
  if (text === null) throw new LlvmError("libLLVM returned a null string where the C API promises one");
  return text;
}

export interface TargetSpec {
  readonly triple: string;
  readonly cpu: string;
  readonly features: string;
  /** Codegen level 0..3 (as clang -O0..-O3). */
  readonly level: number;
}

// Enum values are those of llvm-c (Target.h, TargetMachine.h, Analysis.h, Core.h), LLVM 23.
const CODEGEN_LEVEL = [0, 1, 2, 3];
const RELOC_PIC = 2;
const MODEL_DEFAULT = 0;
const FILE_OBJECT = 1;
const VERIFY_RETURN_STATUS = 1;
const LINKAGE_EXTERNAL = 0;
const LINKAGE_AVAILABLE_EXTERNALLY = 1;
const LINKAGE_APPENDING = 7;
const LINKAGE_INTERNAL = 8;
const LINKAGE_PRIVATE = 9;
const LINKAGE_COMMON = 14;
/** LLVMAttributeFunctionIndex (~0U): the attribute-list slot of the function itself. */
const FUNCTION_ATTRIBUTE_INDEX = -1;
const TYPE_FUNCTION = 9;

/**
 * "Only once" gate of target registration. `LLVMInitialize*` registers into a process-global target table and is not thread-safe; several Workers dlopen the same
 * libLLVM, so across workers the host seam must supply a shared gate (`SharedArrayBuffer` + `Atomics`; Node: packages/host-node/src/init-gate.mjs).
 * `once(arch, run)`: `run` executes only once per architecture across all workers that hold the same gate; other calls wait for it to finish.
 */
export interface InitGate {
  once(arch: string, run: () => void): void;
}

/** Single-thread gate: deduplicates only within this object. */
export function localInitGate(): InitGate {
  const done = new Set<string>();
  return {
    once(arch: string, run: () => void): void {
      if (done.has(arch)) return;
      run();
      done.add(arch);
    },
  };
}

type Arch = "aarch64" | "x86_64";

function archOf(triple: string): Arch {
  const arch = triple.split("-")[0] as string;
  if (arch === "aarch64" || arch === "arm64") return "aarch64";
  if (arch === "x86_64") return "x86_64";
  throw new LlvmError(`unsupported target architecture in triple: ${triple}`);
}

export class Llvm {
  private readonly loaded: LoadedCapi;
  private readonly first = new OutPtr();
  private readonly second = new OutPtr();
  readonly decoder = new TextDecoder();

  /** Synchronous, callback-free C calls use distinct slots for simultaneous outputs. */
  output(second: boolean): OutPtr {
    const slot = second ? this.second : this.first;
    slot.cells.fill(0);
    return slot;
  }
  private readonly gate: InitGate;
  private closed: boolean;
  private borrowers = 0;
  private readonly pinned: boolean;

  private constructor(loaded: LoadedCapi, gate: InitGate, pinned: boolean) {
    this.pinned = pinned;
    this.loaded = loaded;
    this.gate = gate;
    this.closed = false;
  }

  /** Opens libLLVM (each worker opens its own). `gate` is shared by the workers of one process, see InitGate. */
  static open(libraryPath: string, gate: InitGate = localInitGate()): Llvm {
    return new Llvm(loadCapi(libraryPath), gate, /\.dll$/i.test(libraryPath));
  }

  /** For Module / TargetMachine / ProgramJit. */
  get api(): Capi {
    if (this.closed) throw new LlvmError("Llvm has been closed");
    return this.loaded.api;
  }

  /** @internal A native object that needs the library was created (+1) or released (-1). */
  borrow(change: number): void {
    this.borrowers += change;
  }

  /** Fails, and stays open, while a Module, TargetMachine or ProgramJit is alive. */
  close(): void {
    if (this.closed) return;
    if (this.borrowers !== 0) throw new LlvmError(`Llvm is still in use by ${this.borrowers} undisposed object(s)`);
    this.closed = true;
    // Windows: the last FreeLibrary of LLVM-C.dll runs the destructors of LLVM's statics while Node workers still wind down their
    // own handles of it, which ends the process with an access violation at exit; the DLL stays loaded until the process ends.
    if (!this.pinned) this.loaded.lib.close();
  }

  /** Takes a `char *` that LLVM returned and the caller owns: reads it and frees it. */
  takeMessage(message: Ptr): string {
    if (message === 0n) return "";
    try { return cString(message); } finally { this.api.LLVMDisposeMessage(message); }
  }

  /** Takes the message of an `LLVMErrorRef` (non-null = error) and consumes it. */
  checkError(error: Ptr, what: string): void {
    if (error === 0n) return;
    const message = this.api.LLVMGetErrorMessage(error);
    // C API contract: a non-null LLVMErrorRef always has a message (LLVMGetErrorMessage does not return null); cString checks it
    try { throw new LlvmError(`${what}: ${cString(message)}`); } finally { this.api.LLVMDisposeErrorMessage(message); }
  }

  /** Copies out the content of an LLVM memory buffer and frees it. */
  takeBuffer(buffer: Ptr): Uint8Array {
    try {
      return toBuffer(this.api.LLVMGetBufferStart(buffer), Number(this.api.LLVMGetBufferSize(buffer)), true);
    } finally {
      this.api.LLVMDisposeMemoryBuffer(buffer);
    }
  }

  hostTriple(): string {
    return this.takeMessage(this.api.LLVMGetDefaultTargetTriple());
  }

  hostCpu(): string {
    return this.takeMessage(this.api.LLVMGetHostCPUName());
  }

  hostFeatures(): string {
    return this.takeMessage(this.api.LLVMGetHostCPUFeatures());
  }

  /** Registers the target of `triple`'s architecture (workers of the process share the gate; each architecture registers once). */
  initTargets(triple: string): void {
    const arch = archOf(triple);
    const t = this.api; // refused once closed, also for an architecture already registered
    this.gate.once(arch, () => {
      if (arch === "aarch64") {
        t.LLVMInitializeAArch64TargetInfo();
        t.LLVMInitializeAArch64Target();
        t.LLVMInitializeAArch64TargetMC();
        t.LLVMInitializeAArch64AsmPrinter();
        t.LLVMInitializeAArch64AsmParser();
      } else {
        t.LLVMInitializeX86TargetInfo();
        t.LLVMInitializeX86Target();
        t.LLVMInitializeX86TargetMC();
        t.LLVMInitializeX86AsmPrinter();
        t.LLVMInitializeX86AsmParser();
      }
    });
  }

  targetMachine(spec: TargetSpec): TargetMachine {
    return TargetMachine.create(this, spec);
  }

  /** Data layout string of the target. */
  targetDataLayout(spec: TargetSpec): string {
    const machine = this.targetMachine(spec);
    try {
      return machine.dataLayout();
    } finally {
      machine.dispose();
    }
  }

  /** Parses textual IR or bitcode (without `bitcode`, decided by the leading magic: 'BC' 0xC0DE, or the Darwin wrapper header 0x0B17C0DE). */
  parse(bytes: Uint8Array, name: string, bitcode?: boolean): Module {
    return Module.parse(this, bytes, name, bitcode);
  }
}

export class TargetMachine {
  private readonly llvm: Llvm;
  /** 0n once disposed. */
  private pointer: Ptr;
  readonly spec: TargetSpec;

  private constructor(llvm: Llvm, handle: Ptr, spec: TargetSpec) {
    this.llvm = llvm;
    this.pointer = handle;
    this.spec = spec;
    llvm.borrow(1);
  }

  /** @internal */
  get handle(): Ptr {
    if (this.pointer === 0n) throw new LlvmError("TargetMachine has been disposed");
    return this.pointer;
  }

  static create(llvm: Llvm, spec: TargetSpec): TargetMachine {
    if (!CODEGEN_LEVEL.includes(spec.level)) {
      throw new LlvmError(`optimization level ${spec.level}: expected 0..3`);
    }
    llvm.initTargets(spec.triple);
    const api = llvm.api;
    const target = llvm.output(false);
    const message = llvm.output(true);
    if (api.LLVMGetTargetFromTriple(spec.triple, target.view, message.view) !== 0) {
      throw new LlvmError(`LLVMGetTargetFromTriple: ${llvm.takeMessage(message.value)}`);
    }
    const handle = api.LLVMCreateTargetMachine(
      target.value, spec.triple, spec.cpu, spec.features, spec.level, RELOC_PIC, MODEL_DEFAULT,
    );
    if (handle === 0n) throw new LlvmError(`LLVMCreateTargetMachine ${spec.triple}: failed`);
    return new TargetMachine(llvm, handle, spec);
  }

  dataLayout(): string {
    const api = this.llvm.api;
    const layout = api.LLVMCreateTargetDataLayout(this.handle);
    try { return this.llvm.takeMessage(api.LLVMCopyStringRepOfTargetData(layout)); } finally { api.LLVMDisposeTargetData(layout); }
  }

  dispose(): void {
    const machine = this.pointer;
    if (machine === 0n) return;
    this.pointer = 0n;
    this.llvm.borrow(-1);
    this.llvm.api.LLVMDisposeTargetMachine(machine);
  }
}

function hasBitcodeMagic(bytes: Uint8Array): boolean {
  return (bytes[0] === 0x42 && bytes[1] === 0x43 && bytes[2] === 0xc0 && bytes[3] === 0xde)
    || (bytes[0] === 0xde && bytes[1] === 0xc0 && bytes[2] === 0x17 && bytes[3] === 0x0b);
}

/** A module and its own context (one new context per unit, see the file header). */
export class Module {
  private readonly llvm: Llvm;
  private readonly context: Ptr;
  /** 0n once disposed. */
  private pointer: Ptr;
  /** `verify()` passed and nothing changed the module since: the precondition of a native pass. */
  private verified = false;

  private constructor(llvm: Llvm, context: Ptr, handle: Ptr) {
    this.llvm = llvm;
    this.context = context;
    this.pointer = handle;
    llvm.borrow(1);
  }

  /** @internal */
  get handle(): Ptr {
    if (this.pointer === 0n) throw new LlvmError("Module has been disposed");
    return this.pointer;
  }

  static parse(llvm: Llvm, bytes: Uint8Array, name: string, bitcode?: boolean): Module {
    const api = llvm.api;
    const context = api.LLVMContextCreate();
    let handle: Ptr;
    try {
      handle = Module.parseIn(llvm, context, bytes, name, bitcode);
    } catch (error) {
      api.LLVMContextDispose(context);
      throw error;
    }
    return new Module(llvm, context, handle);
  }

  private static parseIn(
    llvm: Llvm, context: Ptr, bytes: Uint8Array, name: string, bitcode: boolean | undefined,
  ): Ptr {
    const api = llvm.api;
    const buffer = api.LLVMCreateMemoryBufferWithMemoryRangeCopy(bytes, BigInt(bytes.length), name);
    const module = llvm.output(false);
    if (bitcode ?? hasBitcodeMagic(bytes)) {
      let bad: number;
      try { bad = api.LLVMParseBitcodeInContext2(context, buffer, module.view); } finally { api.LLVMDisposeMemoryBuffer(buffer); }
      if (bad !== 0) throw new LlvmError(`${name}: failed to parse bitcode`);
    } else {
      // ParseIR takes ownership of the buffer (on success and failure)
      const message = llvm.output(true);
      if (api.LLVMParseIRInContext(context, buffer, module.view, message.view) !== 0) {
        throw new LlvmError(`${name}: ${llvm.takeMessage(message.value)}`);
      }
    }
    return module.value;
  }

  /** Verifies; throws LLVM's explanation if invalid. */
  verify(): void {
    const message = this.llvm.output(false);
    const bad = this.llvm.api.LLVMVerifyModule(this.handle, VERIFY_RETURN_STATUS, message.view);
    const text = this.llvm.takeMessage(message.value);
    if (bad !== 0) throw new LlvmError(text);
    this.verified = true;
  }

  /** Writes the triple and data layout of `machine` into the module. */
  setTarget(machine: TargetMachine): void {
    const api = this.llvm.api;
    const module = this.handle;
    const layout = api.LLVMCreateTargetDataLayout(machine.handle);
    this.verified = false;
    try {
      api.LLVMSetTarget(module, machine.spec.triple);
      api.LLVMSetModuleDataLayout(module, layout);
    } finally { api.LLVMDisposeTargetData(layout); }
  }

  /**
   * COFF has no per-symbol sections unless the target machine asks for them, and lld-link removes unreferenced code only by
   * section: without this the references of dead functions (to globals of modules that are not linked) stay live and fail the
   * link, where ELF (function sections, --gc-sections) and Mach-O (atoms, -dead_strip) drop them. Every externally visible
   * definition (function or global variable) gets its own any-comdat named like the symbol, which is what clang -ffunction-sections
   * -fdata-sections do on Windows; the TargetMachine of the C API gives ELF both by default, COFF neither.
   */
  comdatSections(): void {
    const api = this.llvm.api;
    this.verified = false;
    const comdat = (v: Ptr): void => {
      if (api.LLVMIsDeclaration(v) !== 0 || api.LLVMGetComdat(v) !== 0n) return;
      const linkage = api.LLVMGetLinkage(v);
      if (linkage === LINKAGE_AVAILABLE_EXTERNALLY || linkage === LINKAGE_APPENDING || linkage === LINKAGE_COMMON) return;
      // the verifier refuses a comdat on private linkage; internal is the same for the linker (the symbol is local either way)
      if (linkage === LINKAGE_PRIVATE) api.LLVMSetLinkage(v, LINKAGE_INTERNAL);
      api.LLVMSetComdat(v, api.LLVMGetOrInsertComdat(this.handle, this.nameOf(v)));
    };
    for (let f = api.LLVMGetFirstFunction(this.handle); f !== 0n; f = api.LLVMGetNextFunction(f)) comdat(f);
    for (let g = api.LLVMGetFirstGlobal(this.handle); g !== 0n; g = api.LLVMGetNextGlobal(g)) comdat(g);
  }

  /** Pipeline string of the new pass manager (such as `default<O2>` or `function(sroa,instcombine)`). Passes assume a valid module, so a changed one is verified first. */
  runPasses(pipeline: string, machine: TargetMachine): void {
    const module = this.handle, target = machine.handle;
    if (!this.verified) this.verify();
    this.verified = false;
    const api = this.llvm.api;
    const options = api.LLVMCreatePassBuilderOptions();
    try { this.llvm.checkError(api.LLVMRunPasses(module, pipeline, target, options), pipeline); }
    finally { api.LLVMDisposePassBuilderOptions(options); }
  }

  /** Links in another IR / bitcode (parsed in this module's context, then linked). */
  link(bytes: Uint8Array, name: string, bitcode?: boolean): void {
    const api = this.llvm.api;
    const module = this.handle;
    const source = Module.parseIn(this.llvm, this.context, bytes, name, bitcode);
    this.verified = false;
    // LinkModules2 consumes source
    if (api.LLVMLinkModules2(module, source) !== 0) throw new LlvmError(`${name}: failed to link`);
  }

  /** An external declaration `name` of the function `source`, with its calling convention and all its attributes: they are the ABI. */
  private declareFunction(name: string, source: Ptr): Ptr {
    const api = this.llvm.api;
    if (api.LLVMIsAFunction(source) === 0n || api.LLVMGetPointerAddressSpace(api.LLVMTypeOf(source)) !== 0)
      throw new LlvmError(`inline member: cannot declare ${name}, its definition is not a function in address space 0`);
    const decl = api.LLVMAddFunction(this.handle, name, api.LLVMGlobalGetValueType(source));
    api.LLVMSetFunctionCallConv(decl, api.LLVMGetFunctionCallConv(source));
    // The function itself (-1), the return value (0), then the parameters.
    for (let slot = FUNCTION_ATTRIBUTE_INDEX; slot <= api.LLVMCountParams(source); slot++) {
      const count = api.LLVMGetAttributeCountAtIndex(source, slot);
      if (count === 0) continue;
      const cells = new Uint32Array(count * 2);
      api.LLVMGetAttributesAtIndex(source, slot, new Uint8Array(cells.buffer));
      for (let i = 0; i < count; i++) {
        api.LLVMAddAttributeAtIndex(decl, slot, BigInt(cells[2 * i]!) | (BigInt(cells[2 * i + 1]!) << 32n));
      }
    }
    return decl;
  }

  /** Extract manifest-selected definitions. External storage remains owned by the archive. */
  extractInlinable(keep: ReadonlySet<string>, machine: TargetMachine, dependencies?: string[]): Uint8Array {
    this.verified = false;
    const api = this.llvm.api;
    void machine.handle; // a disposed machine is refused before the module changes
    const selected: Ptr[] = [];
    const local = (value: Ptr): boolean => {
      const linkage = api.LLVMGetLinkage(value);
      return linkage === LINKAGE_INTERNAL || linkage === LINKAGE_PRIVATE;
    };
    api.LLVMSetModuleInlineAsm2(this.handle, "", 0n);
    for (let f = api.LLVMGetFirstFunction(this.handle); f !== 0n;) {
      const next = api.LLVMGetNextFunction(f);
      if (api.LLVMIsDeclaration(f) === 0) {
        const name = this.nameOf(f);
        if (keep.has(name)) { selected.push(f); api.LLVMSetLinkage(f, LINKAGE_EXTERNAL); }
        else if (!local(f)) {
          // Keep calls to unselected archive functions, not their transitive implementation/state.
          api.LLVMSetValueName2(f, "", 0n);
          api.LLVMReplaceAllUsesWith(f, this.declareFunction(name, f));
          api.LLVMDeleteFunction(f);
        }
      }
      f = next;
    }
    if (selected.length !== keep.size) throw new LlvmError("inline manifest entry has no function definition in its bitcode member");
    for (let g = api.LLVMGetFirstGlobal(this.handle); g !== 0n;) {
      const next = api.LLVMGetNextGlobal(g);
      const name = this.nameOf(g);
      if (name === "llvm.used" || name === "llvm.compiler.used") api.LLVMDeleteGlobal(g);
      else if (!local(g) && api.LLVMIsDeclaration(g) === 0) {
        api.LLVMSetInitializer(g, 0n);
        api.LLVMSetLinkage(g, LINKAGE_EXTERNAL);
        // A declaration may not be in a comdat: rustc's COFF objects put globals such as __rust_panic_type_info in one.
        api.LLVMSetComdat(g, 0n);
      }
      g = next;
    }
    // An alias may not name a declaration, and nothing can delete one here. Its users move to the symbol it stands for (its
    // target when it is local); the unused alias, on a definition that stays, is left to globaldce.
    const dataAliases = new Set<string>();
    for (let a = api.LLVMGetFirstGlobalAlias(this.handle); a !== 0n; a = api.LLVMGetNextGlobalAlias(a)) {
      let target = api.LLVMAliasGetAliasee(a);
      while (api.LLVMIsAGlobalAlias(target) !== 0n) target = api.LLVMAliasGetAliasee(target);
      if (!local(a)) {
        const name = this.nameOf(a);
        const type = api.LLVMGlobalGetValueType(a);
        api.LLVMSetValueName2(a, "", 0n);
        if (api.LLVMGetTypeKind(type) === TYPE_FUNCTION) target = this.declareFunction(name, target);
        else { target = api.LLVMAddGlobal(this.handle, type, name); dataAliases.add(name); }
      }
      api.LLVMReplaceAllUsesWith(a, target);
      api.LLVMSetLinkage(a, LINKAGE_INTERNAL);
      api.LLVMAliasSetAliasee(a, selected[0]!);
    }
    this.setTarget(machine);
    this.runPasses("globaldce,strip-dead-prototypes", machine);
    if (dependencies) {
      for (let f = api.LLVMGetFirstFunction(this.handle); f !== 0n; f = api.LLVMGetNextFunction(f)) {
        if (api.LLVMIsDeclaration(f) !== 0) dependencies.push(this.nameOf(f));
      }
    }
    for (let g = api.LLVMGetFirstGlobal(this.handle); g !== 0n; g = api.LLVMGetNextGlobal(g)) {
      const name = this.nameOf(g);
      if (dataAliases.has(name)) throw new LlvmError(`inline definition depends on a data alias: ${name}`);
      if (local(g) && api.LLVMIsGlobalConstant(g) === 0 && api.LLVMIsDeclaration(g) === 0)
        throw new LlvmError(`inline definition depends on private mutable storage: ${name}`);
    }
    for (const f of selected) {
      api.LLVMSetLinkage(f, LINKAGE_AVAILABLE_EXTERNALLY);
      api.LLVMSetComdat(f, 0n); // The archive owns the group; to the linker this is a declaration.
    }
    this.verify();
    return this.writeBitcode();
  }

  private nameOf(value: Ptr): string {
    const length = this.llvm.output(false);
    const start = this.llvm.api.LLVMGetValueName2(value, length.view);
    return this.llvm.decoder.decode(toBuffer(start, Number(length.value), false));
  }

  /** Names of defined functions, in module order. */
  definedFunctions(): string[] {
    const api = this.llvm.api;
    const names: string[] = [];
    for (let f = api.LLVMGetFirstFunction(this.handle); f !== 0n; f = api.LLVMGetNextFunction(f)) {
      if (api.LLVMIsDeclaration(f) === 0) names.push(this.nameOf(f));
    }
    return names;
  }

  writeBitcode(): Uint8Array {
    return this.llvm.takeBuffer(this.llvm.api.LLVMWriteBitcodeToMemoryBuffer(this.handle));
  }

  /** Emits an object file for `machine` (the caller calls setTarget first). */
  emitObject(machine: TargetMachine): Uint8Array {
    const api = this.llvm.api;
    const module = this.handle, target = machine.handle;
    // ELF GC works at section granularity. A cached module may contain unused functions
    // whose imports were pruned from this program; keep each function independently discardable.
    // An explicit section name stops the backend from splitting hot from cold by itself, so a function marked `cold`
    // (the emitter marks every function that never returns) is named into `.text.unlikely.` here: one section per
    // function, and the linker still groups the cold ones together.
    if (machine.spec.triple.includes("linux")) {
      const cold = api.LLVMGetEnumAttributeKindForName("cold", 4n);
      for (let f = api.LLVMGetFirstFunction(this.handle); f !== 0n; f = api.LLVMGetNextFunction(f)) {
        if (api.LLVMIsDeclaration(f) !== 0) continue;
        const unlikely = cold !== 0 && api.LLVMGetEnumAttributeAtIndex(f, FUNCTION_ATTRIBUTE_INDEX, cold) !== 0n;
        api.LLVMSetSection(f, `${unlikely ? ".text.unlikely" : ".text"}.${this.nameOf(f)}`);
      }
    }
    const message = this.llvm.output(true);
    const buffer = this.llvm.output(false);
    const bad = api.LLVMTargetMachineEmitToMemoryBuffer(
      target, module, FILE_OBJECT, message.view, buffer.view,
    );
    if (bad !== 0) throw new LlvmError(`emit object: ${this.llvm.takeMessage(message.value)}`);
    return this.llvm.takeBuffer(buffer.value);
  }

  dispose(): void {
    const module = this.pointer;
    if (module === 0n) return;
    this.pointer = 0n;
    this.llvm.borrow(-1);
    this.llvm.api.LLVMDisposeModule(module);
    this.llvm.api.LLVMContextDispose(this.context);
  }
}
