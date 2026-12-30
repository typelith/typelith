import { objectTarget } from "../toolchain/toolchain.ts";
import type { InlineBitcode } from "../toolchain/liblith.ts";
// @typelith/compiler/driver unit compilation: each .ll unit gets a new LLVMContext → parse → link inline bitcode →
// set target → LLVMVerifyModule → run the optimization pipeline → emit .o bytes → release at once. The serial path and the Worker pool (worker-tasks.ts) call the same function, so the output does not depend on the thread.
// On failure the .ll stays on disk (copied to <cacheDir>/crash/ with tier0, else the one in the work directory), and the error names the path and a verbatim-runnable
// `lith build --from ll` reproduction command (--from ll in build.ts runs this same function).
// With tier0 (L6 `obj/`), objects are addressed by .ll content, target and LLVM version; a hit does not run LLVM.

import type { Llvm, Module, TargetMachine } from "./backend.ts";
import type { Sha256Hex } from "../../hir/ids.ts";
import { encodeWtf8 } from "../../hir/wire/wtf8.ts";
import type { EmittedUnit } from "../../emit/ir/m5-unit.ts";
import { encodeModule } from "../cache/module.ts";
import { hashParts, objKey } from "../cache/keys.ts";
import { openTier0, type Tier0Store } from "../cache/store.ts";
import type { DriverHost } from "../host.ts";

/** Construction arguments of TargetMachine (the same set goes into the L6 key and the reproduction command). */
export interface MachineSpec {
  readonly triple: string;
  readonly cpu: string;
  readonly features: string;
  readonly level: number;
}

/**
 * Compile job for one unit. `llPath`: compileUnit requires it to be written already (write first, then run LLVM, so a process crash still leaves the evidence). compileUnitCached
 * writes it itself only when LLVM really runs (L6 miss or no L6), and also on a hit when `keepLl` is set.
 */
export interface UnitJob {
  readonly inline?: InlineBitcode | undefined;
  readonly emission?: { key: Sha256Hex; symbols: EmittedUnit["symbols"] };
  readonly unit: Pick<EmittedUnit, "name" | "llText">;
  readonly spec: MachineSpec;
  readonly pipeline: string;
  readonly llPath: string;
  /** WTF-8 bytes of `unit.llText`: passed in when the caller already encoded them for writing; shared by parsing and L6 hashing (encoded here otherwise). */
  readonly llBytes?: Uint8Array | undefined;
  /** On failure the .ll is copied here (<cacheDir>/crash); undefined points at llPath itself. */
  readonly crashDir: string | undefined;
  /** The user asked for the work directory (`--work-dir` / `--emit obj`): write .ll on hits too, so the output equals a cold build (compileUnitCached / objFromL6). */
  readonly keepLl?: boolean | undefined;
}

/** LLVM rejected a unit or could not finish it (parse, verify, optimize or codegen). The first line of message is the reason; then the kept path and the reproduction command. */
export class LlvmUnitError extends Error {
  readonly unit: string;
  readonly keptLl: string;
  readonly reproduce: string;
  constructor(unit: string, step: string, detail: string, keptLl: string, reproduce: string) {
    super(`${unit}.ll ${step}: ${detail}\n  .ll kept at: ${keptLl}\n  reproduce: ${reproduce}`);
    this.name = "LlvmUnitError";
    this.unit = unit;
    this.keptLl = keptLl;
    this.reproduce = reproduce;
  }
}

const shellQuote = (s: string, windows: boolean): string => (/^[A-Za-z0-9_./:=@+-]+$/.test(s) ? s
  : windows ? `"${s.replaceAll('"', '\\"')}"` : `'${s.replaceAll("'", "'\\''")}'`);

/** Reproduction command: the same .ll, target and pipeline, running only the LLVM step (`build --from ll` in build.ts). */
export function reproduceCommand(llPath: string, spec: MachineSpec, pipeline: string, inlineDir?: string, platform?: string): string {
  return ["lith", "build", "--from", "ll", llPath, "-o", `${llPath}.o`, "--target", spec.triple, "--cpu", spec.cpu,
    "--features", spec.features, "--llvm-pipeline", pipeline, "--codegen-level", String(spec.level), ...(inlineDir !== undefined ? ["--inline-bitcode", inlineDir] : [])].map(word => shellQuote(word, platform === "win32")).join(" ");
}

/** What compiling a unit asks of the host: where a failed input is kept, and the platform the command to repeat it is for. */
type LlvmHost = Pick<DriverHost, "writeFile" | "mkdirp" | "join"> & { readonly platform?: string };

/** The inlined runtime members as `--inline-bitcode` reads them back: `<dir>/0.bc`, `1.bc` … in link order. */
function keepInline(host: Pick<DriverHost, "writeFile" | "mkdirp" | "join">, kept: string, inline: InlineBitcode | undefined): string | undefined {
  if (inline === undefined || inline.members.length === 0) return undefined;
  const dir = `${kept}.inline-${inline.hash.slice(0, 16)}`;
  host.mkdirp(dir);
  for (const [i, bytes] of inline.members.entries()) host.writeFile(host.join(dir, `${i}.bc`), bytes);
  return dir;
}

export function readInline(host: Pick<DriverHost, "exists" | "readFile" | "join">, dir: string): InlineBitcode {
  const members: Uint8Array[] = [];
  const next = (): string => host.join(dir, `${members.length}.bc`);
  while (host.exists(next())) members.push(host.readFile(next()));
  if (members.length === 0) throw new Error(`--inline-bitcode ${dir}: no 0.bc`);
  // The same directory again if this run fails too
  return { hash: /\.inline-(\w+)$/.exec(dir)?.[1] ?? "replay", members };
}

function failed(host: LlvmHost, job: UnitJob, step: string, e: unknown): LlvmUnitError {
  let kept = job.llPath;
  if (job.crashDir !== undefined) {
    host.mkdirp(job.crashDir);
    // Named by content: the next failure of a unit of this name does not overwrite the input of this one's command
    kept = host.join(job.crashDir, `${job.unit.name}-${hashParts("ll:v1", [job.unit.llText]).slice(0, 16)}.ll`);
    host.writeFile(kept, job.unit.llText);
  }
  const detail = e instanceof Error ? e.message : String(e);
  return new LlvmUnitError(job.unit.name, step, detail, kept, reproduceCommand(kept, job.spec, job.pipeline, keepInline(host, kept, job.inline), host.platform));
}

/**
 * A new TargetMachine per unit, released after use: LLVM's TargetLoweringObjectFile keeps the llvm.used set, recorded by pointer, on the TargetMachine.
 * Reuse across modules made a global of a later module that happened to sit at an old address count as retained (section `.rodata..L<name>` with SHF_GNU_RETAIN, ELF OSABI turned GNU),
 * so output varied with heap layout. The serial path and the Worker pool both come here; each unit sees only its own module, and the .o does not depend on threads or order.
 */
export function compileUnit(host: LlvmHost, llvm: Llvm, job: UnitJob): Uint8Array {
  const machine = llvm.targetMachine(job.spec);
  try {
    return compileUnitWith(host, llvm, machine, job);
  } finally {
    machine.dispose();
  }
}

function compileUnitWith(host: LlvmHost, llvm: Llvm, machine: TargetMachine, job: UnitJob): Uint8Array {
  let module: Module;
  try {
    module = llvm.parse(job.llBytes ?? encodeWtf8(job.unit.llText), `${job.unit.name}.ll`);
  } catch (e) {
    throw failed(host, job, "parse failed", e);
  }
  try {
    let step = "linking inline bitcode failed";
    try {
      for (const [i, bytes] of (job.inline?.members ?? []).entries()) module.link(bytes, `liblith-inline-${i}.bc`, true);
      module.setTarget(machine);
      if (objectTarget(job.spec.triple).format === "coff") module.comdatSections?.();
      step = "failed LLVMVerifyModule";
      module.verify(); // after the last change, or runPasses verifies again
      step = "optimization pipeline failed";
      module.runPasses(job.pipeline, machine);
      step = "object emission failed";
      return module.emitObject(machine);
    } catch (e) {
      throw failed(host, job, step, e);
    }
  } finally {
    module.dispose();
  }
}

/** L6 cache: the store, its cache root (each Worker opens its own store from it) and the version item (cacheVersions().obj in keys.ts). */
export interface ObjCache {
  readonly store: Tier0Store;
  readonly cacheDir: string;
  readonly objVersion: Sha256Hex;
}

export function openObjCache(host: Parameters<typeof openTier0>[0], cacheDir: string, objVersion: Sha256Hex, warn?: (text: string) => void): ObjCache {
  return { store: openTier0(host, cacheDir, warn), cacheDir, objVersion };
}

/** Directory that keeps failed units: <cacheDir>/crash with a cache root, else undefined (they stay in the work directory). */
export function crashDirOf(host: Pick<DriverHost, "join">, cache: Pick<ObjCache, "cacheDir"> | undefined): string | undefined {
  return cache === undefined ? undefined : host.join(cache.cacheDir, "crash");
}

type L6 = { readonly store: Tier0Store; readonly objVersion: Sha256Hex };

/** L6 key of a unit (the one compileUnitCached looks up). */
export function unitObjKey(cache: Pick<L6, "objVersion">, job: Pick<UnitJob, "spec" | "pipeline" | "inline">, llBytes: Uint8Array): { readonly key: Sha256Hex; readonly llHash: Sha256Hex } {
  const { spec } = job;
  return objKey({
    objVersion: cache.objVersion, triple: spec.triple, cpu: spec.cpu, features: spec.features,
    pipeline: job.pipeline, codegenLevel: spec.level, llBytes, fastpath: job.inline?.hash ?? "none",
  });
}

/**
 * compileUnit through the L6 cache; with cache undefined LLVM runs every time. `llvm` is lazy: taken only when LLVM really runs (a Worker whose units all hit does not open
 * libLLVM). Unless `keepLl` is set, .ll is also written only then (a hit does 0 .ll writes and 0 LLVM parses; driver-warm-io-budget.test.mjs).
 */
export function compileUnitCached(
  host: LlvmHost, cache: L6 | undefined, llvm: () => Llvm, job: UnitJob,
): Uint8Array {
  const llBytes = job.llBytes ?? encodeWtf8(job.unit.llText);
  const run = (): Uint8Array => {
    host.writeFile(job.llPath, llBytes);
    return compileUnit(host, llvm(), { ...job, llBytes });
  };
  if (cache === undefined) return run();
  if (job.keepLl === true) host.writeFile(job.llPath, llBytes);
  const { spec, pipeline, unit } = job;
  const { key, llHash } = unitObjKey(cache, job, llBytes);
  const object = cache.store.through("obj", key,
    () => `unit ${unit.name}; key = H(objVersion ${cache.objVersion.slice(0, 16)}, ${spec.triple}, ${spec.cpu}, "${spec.features}", ${pipeline}, level ${spec.level}, ll ${llHash.slice(0, 16)}, fastpath ${job.inline?.hash ?? "none"})`,
    job.keepLl === true ? () => compileUnit(host, llvm(), { ...job, llBytes }) : run);
  if (job.emission) {
    const data = encodeModule(key, job.emission.symbols);
    if (cache.store.verify) cache.store.check("emit", job.emission.key, data, () => unit.name);
    else cache.store.write("emit", job.emission.key, data);
  }
  return object;
}

/**
 * Probes L6 before dispatch: on a hit it writes the .o to `objPath` and returns true, and the caller dispatches no task and does not open LLVM. Under VERIFY it always returns false
 * (VERIFY must recompute and compare, which compileUnitCached does).
 */
export function objFromL6(host: Pick<DriverHost, "writeFile">, cache: L6 | undefined, job: Pick<UnitJob, "spec" | "pipeline" | "inline" | "unit" | "llPath" | "keepLl">, objPath: string): boolean {
  if (cache === undefined || cache.store.verify) return false;
  const llBytes = encodeWtf8(job.unit.llText);
  const bytes = cache.store.peek("obj", unitObjKey(cache, job, llBytes).key);
  if (bytes === undefined) return false;
  if (job.keepLl === true) host.writeFile(job.llPath, llBytes);
  host.writeFile(objPath, bytes);
  return true;
}
