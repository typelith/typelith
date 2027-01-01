// @typelith/compiler/driver `lith watch --run` hot-reload engine.
// - HotConnection: 512 MiB handshake arena (links locally BEFORE sending dev.hotBegin), timed ack read (HOT_ACK_TIMEOUT_MS).
// MIR digests select edited bodies. Only Engine-HotReload authorizes reuse and publication.

import { WorkerReachability } from "../hot-reload/hot-workers.ts";
import { HotTypes, bindBody, type BoundBody } from "../hot-reload/hot-evidence.ts";
import { checkHotPatch, hotGeneration, type HotSignature, type HotBody, type HotField, type HotSlot } from "../hot-reload/hot-admit.gen.ts";
import { subtypeEvidence } from "../../hir/types/subtype-driver.ts";
import { referencesOf } from "../../mir/legalization/m4-references.ts";
import type { MirInstance } from "../../mir/optimization/m3-instantiate.ts";
import { EFF_CALL, EFF_WRITE, OP_CALL, OP_CLASS_NEW, OP_DBG_SAFEPOINT, OP_FIELD_GET, OP_GLOBAL_GET, OP_GLOBAL_SET, OP_LOCAL_SET, OP_TDZ_MARK, opInfo } from "../../mir/ir/ops.ts";
import { FK_INIT, type MirModule } from "../../mir/ir/body.ts";
import { canonicalKeys, constantPatch } from "../hot-reload/hot-constants.ts";
import { mirFuncDigest } from "../../mir/analysis/body-hash.ts";
import { instantiateModuleDev, lowerModuleMir1 } from "../../mir/pipeline/dev-pipeline.ts";
import { fieldStorageRep } from "../../mir/ir/object-layout.ts";
import type { ClassView, FieldView, LibItems, ProgramView } from "../../mir/ir/program-view.ts";
import { typeEntryChildren } from "../../hir/types/type-walk.gen.ts";
import { TY_BOOLEAN, TY_IFACE, TY_LIT, TY_NULL, TY_NUMBER, TY_STRING, TY_UNDEFINED, TY_UNION } from "../../hir/types/types.ts";
import { asProgramTypeId, makeDefKey, splitDefKey } from "../../hir/ids.ts";
import type { ReadableSeg } from "../../hir/tree/segment.ts";
import {
  HOT_ABORTED_IMAGE, HOT_ABORTED_INIT, HOT_ABORTED_TYPES, HOT_APPLIED, HOT_RESTART_ISOLATES, MAIN_ISOLATE_ONLY,
} from "../../emit/ir/m5-abi.gen.ts";
import { staticTypeMembers } from "../../emit/objects/m5-members.ts";
import { sym } from "../../emit/ir/m5-mangle.ts";
import { isSubclassOf } from "../../mir/facts/m2-solve-tfa.ts";
import { missingFieldAction } from "../../emit/hot-reload/m5-hot-layout.ts";
import { repSlotKind, emitReplacementUnit, type ReplacementUnit } from "../../emit/runtime/m5-program-units.ts";
import type { RemoteHotJit } from "../codegen/backend.ts";
import { devModuleKeys, liveInstances, type EmissionContext } from "../pipeline.ts";
import { pushAll, pushTo } from "../../hir/tree/arrays.ts";

/** Keep human diagnostics on one line. Structured symbol identities are left untouched. */
function quoted(text: string): string {
  return `'${text.replace(/[\r\n]/g, " ")}'`;
}

interface Incompatibility {
  readonly code: string;
  readonly symbol: string;
  readonly before: unknown;
  readonly after: unknown;
  readonly message: string;
}

import { readHello, receipt, transfer, type HotChannel, type HotHello } from "../hot-reload/hot-channel.ts";
export type { HotChannel } from "../hot-reload/hot-channel.ts";

/** How long a committed patch may wait for the program's next idle point before lith watch restarts it. */
export const HOT_ACK_TIMEOUT_MS = 10_000;

/**
 * Deterministic precedence for process-boundary `[hot-restart]` reasons checked
 * before in-process patch admission (`HotImageState.plan`).
 *
 * Order (highest to lowest):
 * 1. `reload`     — explicit hard reload or inspector promotion
 * 2. `ffi`        — static FFI or Node-API link surface changed
 * 3. `assets`     — static embedded asset set changed
 * 4. `shards`     — a newly required runtime shard is not linked in the live image (`S_1 ⊈ S_0`)
 * 5. `no_channel` — no live hot channel to commit a patch into
 *
 * All five require relinking or replacing the process image itself, so they take
 * precedence over in-process planner incompatibilities (e.g. `inheritance`, `fields`,
 * `module_init`): importing `@typelith/db/sqlite` both requires the unlinked `sqlite`
 * shard and introduces `class SqlError extends Error`, and must report `shards`.
 * Provider-less shards pulled in solely by archive symbol extraction (e.g. `intl`)
 * are still checked by `linkShards` on the compiled patch object after `plan()`.
 */
export interface WatchRestartInputs {
  readonly forceRestart: boolean;
  readonly ffiChanged: boolean;
  readonly relinkAssets: boolean;
  readonly newShard: boolean;
  readonly hasChannel: boolean;
}

export interface WatchRestartDecision {
  readonly code: "reload" | "ffi" | "assets" | "shards" | "no_channel";
  readonly reason: string;
}

export function classifyWatchRestart(input: WatchRestartInputs): WatchRestartDecision | undefined {
  if (input.forceRestart) return { code: "reload", reason: "[hot-restart] requested" };
  if (input.ffiChanged) return { code: "ffi", reason: "[hot-restart] FFI surface changed" };
  if (input.relinkAssets) return { code: "assets", reason: "[hot-restart] static assets changed" };
  if (input.newShard) return { code: "shards", reason: "[hot-restart] new runtime shard" };
  if (!input.hasChannel) return { code: "no_channel", reason: "[hot-restart] no live hot channel" };
  return undefined;
}

/** Only an initializer abort acknowledges that the executor restored the published slots. */
const ACK_REASONS = new Map<number, [string, string]>([
  [Number(HOT_RESTART_ISOLATES), ["HOT_RESTART_ISOLATES", "multiple live isolates"]],
  [Number(HOT_ABORTED_TYPES), ["HOT_ABORTED_TYPES", "patch aborted: the runtime refused its new type rows"]],
  [Number(HOT_ABORTED_IMAGE), ["HOT_ABORTED_IMAGE", "patch aborted: the runtime refused its globals image"]],
  [Number(HOT_ABORTED_INIT), ["HOT_ABORTED_INIT", "patch aborted: a new module's initialization threw (reported above)"]],
]);

export class HotConnection {
  private channel: HotChannel;
  private readonly base: bigint;
  private resumed: ((hello: HotHello) => void) | undefined;
  private disposed = false;
  private readonly jit: RemoteHotJit;
  private readonly absolute: ReadonlyMap<string, bigint>;
  private readonly symbols: Map<string, bigint>;
  private readonly page: number;
  /** The executor's patch arena: batches are linked at `cursor` and never overlap committed ones. */
  private cursor: bigint;
  private readonly end: bigint;
  private epoch: bigint;
  private id = 0;

  private constructor(channel: HotChannel, jit: RemoteHotJit, symbols: Map<string, bigint>, hello: HotHello) {
    this.channel = channel;
    this.base = hello.arena;
    this.jit = jit;
    this.absolute = symbols;
    this.symbols = new Map(symbols);
    this.page = hello.page;
    this.cursor = hello.next;
    this.end = hello.arena + hello.size;
    this.epoch = hello.epoch;
    this.listen(channel);
  }

  private listen(current: HotChannel): void {
    current.setReconnect?.(async replacement => {
      const hello = await readHello(replacement);
      // readHello rejects duplicate names before this exact set comparison.
      if (hello.symbols.length !== this.absolute.size ||
          hello.symbols.some(([name, address]) => this.absolute.get(name) !== address) ||
          hello.arena !== this.base || hello.page !== this.page || hello.arena + hello.size !== this.end) {
        throw new Error("hot reconnect does not match the live executor");
      }
      const validate = (): void => {
        if (this.disposed || this.channel !== current || hello.next < this.cursor ||
            hello.epoch < this.epoch || hello.epoch > this.epoch + (this.resumed ? 1n : 0n)) {
          throw new Error("stale hot reconnect");
        }
      };
      validate();
      await replacement.write({ version: 1, type: "dev.run" });
      return () => {
        validate();
        this.listen(replacement);
        this.channel = replacement;
        if (this.resumed) this.resumed(hello);
        else this.cursor = hello.next;
      };
    });
  }

  static async open(channel: HotChannel, library: string, openJit: (path: string, page: number, traces: boolean) => RemoteHotJit): Promise<HotConnection> {
    const hello = await readHello(channel);
    const symbols = new Map<string, bigint>(hello.symbols);
    const jit = openJit(library, hello.page, true);
    try {
      for (const [name, address] of symbols) jit.defineAbsolute(name, address);
      await channel.write({ version: 1, type: "dev.run" });
      return new HotConnection(channel, jit, symbols, hello);
    } catch (error) {
      jit.dispose();
      throw error;
    }
  }

  get arenaRemaining(): number { return Number(this.end - this.cursor); }

  has(symbol: string): boolean { return this.symbols.has(symbol); }

  /**
   * Link the replacement object locally into the arena's free tail BEFORE sending anything over the channel.
   * If local linking fails, the channel protocol stays completely untouched.
   */
  async commit(
    object: Uint8Array,
    entry: string,
    exports: readonly string[] = [],
    timeoutMs = HOT_ACK_TIMEOUT_MS,
    phase?: (name: string) => void,
    mainOnly = false,
    reserve?: () => void,
  ): Promise<{ readonly applied: true } | { readonly applied: false; readonly rolledBack?: boolean; readonly code: string; readonly reason: string }> {
    if (this.resumed || this.disposed) throw new Error("hot connection busy or disposed");
    const pageBig = BigInt(this.page);
    const capacity = BigInt(this.page * (16 + Math.ceil(object.length / this.page) * 4));
    if (this.cursor + capacity > this.end) return { applied: false, code: "arena_exhausted", reason: "hot patch arena exhausted" };
    // Link locally into the unused arena tail before sending dev.hotBegin.
    this.jit.beginBatch(this.cursor, capacity);
    // addObject can register symbols even if lookup, transfer or init later fails.
    reserve?.();
    this.jit.addObject(object);
    const entryAddress = this.jit.lookup(entry);
    const resolvedExports: [string, bigint][] = exports.map(name => [name, this.jit.lookup(name)]);
    const segments = this.jit.seal();
    if (segments.length === 0) throw new Error("remote JIT produced no segments");

    let maxEnd = this.cursor;
    for (const s of segments) {
      const end = s.address + s.size;
      if (end > maxEnd) maxEnd = end;
    }
    const nextCursor = ((maxEnd + pageBig - 1n) / pageBig) * pageBig;

    phase?.("link");
    const id = ++this.id;
    let status: number | undefined;
    for (;;) {
      const channel = this.channel;
      const resumed = new Promise<HotHello>(resolve => { this.resumed = resolve; });
      let timer: ReturnType<typeof setTimeout> | undefined;
      let active = true;
      try {
        const send = async () => {
          await transfer(channel, id, this.epoch, mainOnly ? MAIN_ISOLATE_ONLY : 0n, entryAddress, segments);
          phase?.("transfer");
          return channel.read(timeoutMs);
        };
        const result = await Promise.race([
          send().then(reply => ({ reply }), async error => {
            if (!active || !channel.setReconnect) throw error;
            // A disconnect can occur after publication but before the receipt.
            // Wait for the target to authenticate its epoch and arena position.
            return Promise.race([resumed, new Promise<HotHello>((_, reject) => {
              timer = setTimeout(() => reject(error), timeoutMs);
            })]);
          }),
          resumed,
        ]);
        if ("reply" in result) {
          status = receipt(result.reply, id, this.epoch, nextCursor);
        } else if (result.epoch === this.epoch + 1n && result.next === nextCursor) {
          status = Number(HOT_APPLIED);
        } else if (result.epoch === this.epoch && result.next === this.cursor) {
          // Safe to resend only if the executor never touched this span.
          continue;
        } else {
          throw new Error("hot reconnect found an incomplete or rejected batch");
        }
        this.cursor = nextCursor;
        break;
      } finally {
        active = false;
        this.resumed = undefined;
        if (timer !== undefined) clearTimeout(timer);
      }
    }
    if (status === undefined) {
      return { applied: false, code: "idle_timeout", reason: "program did not reach an idle point before timeout" };
    }
    if (status === Number(HOT_APPLIED)) {
      this.epoch += 1n;
      for (const [name, address] of resolvedExports) {
        this.symbols.set(name, address);
        this.jit.defineAbsolute(name, address);
      }
      return { applied: true };
    }
    const [code, reason] = ACK_REASONS.get(status) ?? ["unknown_ack", `patch aborted (status ${status})`];
    return { applied: false, rolledBack: status === Number(HOT_ABORTED_INIT), code, reason };
  }

  dispose(): void {
    this.disposed = true;
    this.channel.setReconnect?.(undefined);
    this.jit.dispose();
  }
}

interface InstanceSnapshot {
  readonly inst: MirInstance;
  readonly signature?: HotSignature<number> | undefined;
  readonly hash: string;
  readonly refs: ReadonlySet<string>;
  readonly certificate: BoundBody;
  readonly creates: ReadonlySet<string>;
}

interface ModuleSnapshot {
  readonly mir: MirModule;
  readonly segment: ReadableSeg;
  readonly initReads: ReadonlySet<string>;
  readonly instances: Map<string, InstanceSnapshot>;
  readonly classes: Map<string, ClassView>;
  readonly environments: Map<string, Int32Array>;
  readonly types: HotTypes;
  readonly view: ProgramView;
}

function moduleSnapshot(ctx: EmissionContext, key: string, types: HotTypes, index: (def: string) => number, previous?: ModuleSnapshot): ModuleSnapshot {
  const seg = ctx.hirModules.get(key)!;
  const overloads = ctx.view.overloads?.get(seg.moduleKey);
  const mir = lowerModuleMir1(seg, ctx.view);
  const keys = canonicalKeys(seg, mir);
  const rows = new Map<string, number>();
  for (let i = 0; i < seg.declCount; i++) {
    const base = makeDefKey(seg.moduleKey, seg.getDecl(i).declPath);
    rows.set(base, i);
    // Specializations have distinct signatures but share their implementation's capture row.
    for (const entry of overloads?.entries.get(base) ?? []) rows.set(entry, i);
  }
  const classes = new Map<string, ClassView>();
  for (const c of ctx.view.allClasses(new Set([key]))) if (c.moduleKey === key) classes.set(c.defKey, c);
  const environments = new Map<string, Int32Array>();
  for (const cls of classes.values()) if (cls.literalKeys) environments.set(cls.defKey, types.literalCaptures(ctx.view, cls));
  const instances = new Map<string, InstanceSnapshot>();
  const initReads = new Set<string>();
  // Compare canonical M1 bodies before M4. A resident body keeps its own
  // program type IDs and certificate until it actually needs re-emission.
  const selected = new Set<string>();
  const hashes = new Map<string, string>();
  for (const fn of mir.funcs) {
    const def = mir.def(fn.defIdx);
    const hash = mirFuncDigest(fn, keys);
    hashes.set(def, hash);
    const prior = previous?.instances.get(def);
    if (prior?.hash === hash && !previous?.environments.size && !environments.size) {
      const sig = fn.kind === FK_INIT || fn.coroStep ? undefined : types.signature(ctx, seg, rows.get(def)!, { defKey: def, func: fn });
      if (prior.signature?.signature === sig?.signature && (!sig || (prior.signature && sameVector(prior.signature.captures, sig.captures)))) {
        instances.set(def, prior);
        if (fn.kind === FK_INIT) for (const read of previous!.initReads) initReads.add(read);
        continue;
      }
    }
    selected.add(def);
  }
  const compiled = instantiateModuleDev(ctx.view, mir, selected);
  const live = liveInstances(ctx.view, compiled.concat([...instances.values()].map(item => item.inst)),
    inst => instances.get(inst.defKey)?.refs ?? referencesOf(ctx.view, inst).defs);
  const generic = new Map(mir.funcs.map(fn => [fn.defIdx, fn]));
  for (const inst of live) {
    const def = inst.defKey;
    if (instances.has(def)) continue;
    const fn = generic.get(inst.func.defIdx)!;
    // Read before M4 adds a load of the overwritten word for DRC.
    if (fn.kind === FK_INIT) for (const b of fn.body.blockOrder()) for (const i of fn.body.instsOf(b)) {
      if (fn.body.op(i) === OP_GLOBAL_GET) initReads.add(ctx.view.canonical(mir.def(fn.body.a(i))));
    }
    const row = rows.get(def);
    let signature = fn.kind === FK_INIT || fn.coroStep ? undefined : types.signature(ctx, seg, row!, inst);
    const creates = new Set<string>(), reads = new Set<string>();
    const owner = row === undefined ? -1 : seg.getDecl(row).ownerDecl;
    if (owner >= 0) reads.add(makeDefKey(seg.moduleKey, seg.getDecl(owner).declPath));
    const body = inst.func.body;
    for (const b of body.blockOrder()) for (const i of body.instsOf(b)) {
      if (body.op(i) === OP_CLASS_NEW) creates.add(ctx.view.canonical(mir.def(body.a(i))));
      if (body.op(i) === OP_FIELD_GET && body.fixOperand(i, 0) >= 0) reads.add(mir.def(body.fixOperand(i, 0)));
    }
    if (signature) for (const name of reads) {
      const env = environments.get(name);
      if (env?.length) signature = { ...signature, captures: Int32Array.from([...signature.captures, ...env]) };
    }
    instances.set(def, { inst, signature, creates, refs: referencesOf(ctx.view, inst).defs,
      hash: hashes.get(def)!, certificate: types.body(ctx, inst, index(def)) });
  }
  return { mir, segment: seg, initReads, instances, classes, environments, types, view: ctx.view };
}

function sameVector(a: Int32Array, b: Int32Array): boolean {
  return a.length === b.length && a.every((word, i) => b[i] === word);
}

// A fresh tid can meet any earlier generation, including a field that was
// removed and then reintroduced. Only these predicates check the whole value.
function checkedField(state: ModuleSnapshot, field: FieldView): boolean {
  const work = new Set([field.type]);
  for (const id of work) {
    const entry = state.view.types.getType(id);
    switch (entry?.tag) {
      case TY_BOOLEAN: case TY_NUMBER: case TY_STRING: case TY_NULL: case TY_UNDEFINED: case TY_LIT: break;
      case TY_UNION: for (const child of entry.members) work.add(child); break;
      default: return false;
    }
  }
  return true;
}

// Joined IDs include type arguments but an interface's expansion is looked
// up by owner. Check those bodies too, terminating on recursive interfaces.
function stableExpansions(before: ModuleSnapshot, after: ModuleSnapshot, type: number): boolean {
  const work = new Set([type]);
  for (const id of work) {
    if (!id) continue;
    const entry = before.view.types.getType(id);
    if (!entry) return false;
    if (entry.tag === TY_IFACE) {
      const a = before.view.types.ifaceBody?.(entry.def), b = after.view.types.ifaceBody?.(entry.def);
      if ((a && before.types.id(a)) !== (b && after.types.id(b))) return false;
      if (a) work.add(a);
    }
    for (const child of typeEntryChildren(entry)) work.add(child);
  }
  return true;
}

/** The members that the row of a class value has, by name, each with what a change of it would show. */
function staticsOf(view: ProgramView, cls: string): ReadonlyMap<string, string> {
  return new Map(staticTypeMembers(view, cls).map((m) => [m.name, `${m.flags} ${m.kind === "accessor" ? `${m.getter} ${m.setter}` : m.defKey}`]));
}

function classChange(previous: ModuleSnapshot | undefined, next: ModuleSnapshot, fields: HotField<number>[], fresh: Set<string>, evolve: boolean, known: (symbol: string) => boolean): Incompatibility | undefined {
  for (const [def, cls] of next.classes) {
    if (!previous?.classes.has(def) && cls.superDef !== undefined) {
      return { code: "inheritance", symbol: def, before: null, after: cls.superDef, message: `[hot-restart] class ${quoted(cls.name)} adds inheritance` };
    }
  }
  if (!previous) return;
  for (const [def, old] of previous.classes) {
    const now = next.classes.get(def);
    const label = old.literalKeys ? "object literal class" : `class ${quoted(old.name)}`;
    const issue = (code: string, reason: string, before: unknown, after: unknown) =>
      ({ code, symbol: def, before, after, message: `[hot-restart] ${label} ${reason}` });
    if (!now) return issue("class_removed", "removed", old.name, null);
    if (old.superDef !== now.superDef) return issue("inheritance", "inheritance changed", old.superDef, now.superDef);
    const layout = (view: ProgramView, f: FieldView) => {
      const rep = fieldStorageRep(view, f);
      return Int32Array.of(f.slot, repSlotKind(rep), rep);
    };
    const mismatch = () => issue("fields", "field layout changed", old.fields, now.fields);
    const from = previous.environments.get(def), to = next.environments.get(def);
    const isolated = from && to && !sameVector(from, to);
    // A private capture never migrates. Old objects keep their tid, metadata and
    // typed readers. Every constructor site must allocate the new row.
    if (isolated) fresh.add(def);
    const left = isolated ? old.fields.filter(f => !f.hidden) : old.fields;
    const right = isolated ? now.fields.filter(f => !f.hidden) : now.fields;
    const ctx = next.types.ctx;
    const pair = (x: ModuleSnapshot, a: FieldView, y: ModuleSnapshot, b: FieldView) => {
      const source = x.types.id(a.type), target = y.types.id(b.type);
      return { prior: layout(x.view, a), next: layout(y.view, b), source, target,
        edges: [...subtypeEvidence(ctx, source, target) ?? [], ...subtypeEvidence(ctx, target, source) ?? []] };
    };
    const same = left.length === right.length && left.every((a, i) => {
      const b = right[i]!;
      return a.name === b.name && a.ownerDef === b.ownerDef && a.hidden === b.hidden && a.narrowStorage === b.narrowStorage;
    });
    const stableType = (a: FieldView, b: FieldView) =>
      previous.types.id(a.type) === next.types.id(b.type) && stableExpansions(previous, next, a.type);
    const shared = same ? left.map((a, i) => pair(previous, a, next, right[i]!)) : [];
    if (same && left.every((a, i) => stableType(a, right[i]!)) &&
        checkHotPatch({ ctx, fields: shared, slots: [], retained: [], changed: [] })) {
      pushAll(fields, shared);
    } else {
      // Only nominal public slots have a stable JS name. A changed row is
      // never reused: certify each immutable physical generation separately.
      if (!evolve || old.literalKeys || now.literalKeys ||
          [...left, ...right].some(f => f.hidden || f.inherited || f.mixed)) return mismatch();
      // The lens moves values by name. For opaque payloads require the
      // identical declaration in every generation, even across reordering.
      // This invariant is transitive. Only fully checked types can have gaps.
      const byName = new Map(right.map(f => [f.name, f]));
      for (const a of left) {
        const b = byName.get(a.name);
        if (b) byName.delete(a.name);
        if (b && a.ownerDef === b.ownerDef && stableType(a, b)) continue;
        if (!checkedField(previous, a) || (b && !checkedField(next, b))) return mismatch();
      }
      for (const b of byName.values()) if (!checkedField(next, b)) return mismatch();
      pushAll(fields, left.map(f => pair(previous, f, previous, f)));
      pushAll(fields, right.map(f => pair(next, f, next, f)));
      fresh.add(def);
    }
    // An epoch-zero method dictionary is immutable. New selectors on existing entries are fine.
    if (old.ctorDefKey !== now.ctorDefKey || old.methods.length !== now.methods.length ||
        old.methods.some((a, i) => {
          const b = now.methods[i]!;
          return a.name !== b.name || a.defKey !== b.defKey || a.isStatic !== b.isStatic || a.isAbstract !== b.isAbstract;
        }) || old.accessors.length !== now.accessors.length ||
        old.accessors.some((a, i) => {
          const b = now.accessors[i]!;
          return a.name !== b.name || a.kind !== b.kind || a.defKey !== b.defKey;
        })) return issue("methods", "methods changed", { methods: old.methods, accessors: old.accessors }, { methods: now.methods, accessors: now.accessors });
    // The rows of a class value that the program holds are those of the first image, for the classes below this one too.
    const before = staticsOf(previous.view, def), after = staticsOf(next.view, def);
    const moved = [...before.keys(), ...after.keys()].find((name) => before.get(name) !== after.get(name));
    if (moved !== undefined && next.view.allClasses().some((c) => isSubclassOf(next.view, next.view.canonical(c.defKey), def) && known(sym.sclo(sym.ctorKey(next.view.canonical(c.defKey)))))) {
      return issue("statics", `static member ${quoted(moved)} changed`, before.get(moved), after.get(moved));
    }
  }
  return undefined;
}

/** Finalizers can precede their contributors in initOrder. Preserve the origin and opaque
 * collection key without interpreting a macro package's private payload. */
function changedCollection(ctx: EmissionContext, modules: ReadonlyMap<string, ModuleSnapshot>, reused: ReadonlySet<string>) {
  for (const [moduleKey, segment] of ctx.hirModules) {
    if (reused.has(moduleKey)) continue;
    const previous = modules.get(moduleKey)?.segment;
    if (previous === segment) continue;
    const old = previous?.collections() ?? [], next = segment.collections();
    for (let i = 0; i < Math.max(old.length, next.length); i++) {
      const a = old[i], b = next[i];
      if (a?.key !== b?.key || a?.namespace !== b?.namespace || a?.payload !== b?.payload) {
        return { moduleKey, namespace: (b ?? a)!.namespace, before: a?.key, after: b?.key };
      }
    }
  }
  return undefined;
}

// Walk M1, before DRC adds writes. A new image owns its own globals only.
// Diagnostics remain visible on abort. Unresolved calls and shared writes
// must run in a fresh process, even when a later module is the one to throw.
function unsafeInitializer(view: ProgramView, lib: LibItems | undefined, roots: readonly MirInstance[],
    find: (def: string) => InstanceSnapshot | undefined): string | undefined {
  if (!roots.length) return;
  const fresh = new Set(roots.map(inst => inst.module.moduleKey));
  const error = view.stdGlobalClasses().get("Error");
  const errorCtor = error && view.classInfo(error)?.ctorDefKey;
  const diagnostic = lib?.get("console.error")?.def;
  const queue = new Set(roots);
  for (const inst of queue) {
    const mod = inst.module;
    const fn = mod.funcs.find(f => f.defIdx === inst.func.defIdx);
    if (!fn) return inst.defKey;
    const body = fn.body;
    for (const block of body.blockOrder()) for (const i of body.instsOf(block)) {
      const op = body.op(i);
      if (op === OP_LOCAL_SET || op === OP_DBG_SAFEPOINT || !(opInfo(op).effect & (EFF_WRITE | EFF_CALL))) continue;
      if (op === OP_GLOBAL_SET || op === OP_TDZ_MARK) {
        const owner = view.decl(mod.def(body.a(i)))?.moduleKey;
        if (owner && fresh.has(owner)) continue;
      }
      if (op !== OP_CALL) return inst.defKey;
      const target = view.canonical(mod.def(body.a(i)));
      if (target === diagnostic) continue;
      // Error(message, options) may read a user-defined cause getter.
      if (target === errorCtor && body.listOperands(i).length <= 2) continue;
      const callee = find(target);
      if (!callee) return target;
      queue.add(callee.inst);
    }
  }
  return undefined;
}

export interface HotPlanResult {
  readonly mainOnly?: boolean;
  readonly issue?: Incompatibility & { readonly moduleKey?: string; readonly utf8Pos?: number | undefined; readonly collection?: ReturnType<typeof changedCollection> };
  readonly restart?: string | undefined;
  readonly unit?: ReplacementUnit | undefined;
  readonly added?: readonly string[] | undefined;
  readonly modules?: ReadonlySet<string> | undefined;
  readonly reserve?: (() => void) | undefined;
  readonly inspectBodies?: readonly MirInstance[] | undefined;
  readonly accept?: (() => void) | undefined;
}

/** The running image could not be read: there is nothing to compare an edit with. */
class ImageError extends Error {}

/** The state of the running image. A module is read when a plan first needs it, so that no save waits for the whole program. */
export class HotImageState {
  private readonly guarded: boolean;
  private readonly modules = new Map<string, ModuleSnapshot>();
  private readonly workers: WorkerReachability;
  private readonly indices = new Map<string, number>();
  // Forked generations can outlive their creator. Only unchecked closure returns
  // can acquire new premises later, since live physical field layouts stay fixed.
  private readonly historical = new Set<BoundBody>();
  private reserved = new Map<string, number>();
  private generations = new Map<string, number>();
  private types: HotTypes;
  private reachable: ReadonlySet<string> | undefined;
  private readonly index = (def: string): number => {
    if (!this.indices.has(def)) this.indices.set(def, this.indices.size);
    return this.indices.get(def)!;
  };

  private readonly callers = new Map<string, Set<string>>();

  private indexCalls(state: ModuleSnapshot, add: boolean): void {
    for (const [def, item] of state.instances) for (const ref of item.refs) {
      const set = this.callers.get(ref);
      if (add) {
        if (set === undefined) this.callers.set(ref, new Set([def]));
        else set.add(def);
      } else if (set?.delete(def) && !set.size) this.callers.delete(ref);
    }
  }

  private readonly image: { readonly ctx: EmissionContext; readonly types: HotTypes };
  private readonly known: ReadonlySet<string>;
  private readonly unread: Set<string>;
  private dependents: Map<string, string[]> | undefined;

  /** `ctx` is the image's own: nothing may change it later. */
  constructor(ctx: EmissionContext) {
    this.guarded = ctx.hot;
    this.workers = new WorkerReachability(ctx.entryInitOrders);
    this.reachable = ctx.view.reachableDefs;
    this.types = new HotTypes(ctx);
    this.image = { ctx, types: this.types };
    this.known = new Set(devModuleKeys(ctx));
    this.unread = new Set(this.known);
  }

  private read(key: string): ModuleSnapshot | undefined {
    if (!this.unread.has(key)) return undefined;
    try {
      const state = moduleSnapshot(this.image.ctx, key, this.image.types, this.index);
      this.modules.set(key, state);
      this.indexCalls(state, true);
      this.unread.delete(key);
      return state;
    } catch (e) {
      throw new ImageError(e instanceof Error ? e.message : String(e));
    }
  }

  /** The modules of the image that can name a definition of `moduleKey`: they import from it or have one of its types, directly or through others. */
  private dependentsOf(moduleKey: string): Iterable<string> {
    if (this.dependents === undefined) {
      const { program, hirModules } = this.image.ctx;
      this.dependents = new Map();
      for (const key of this.known) {
        const seg = hirModules.get(key)!;
        const names = new Set<string>();
        for (let i = 0; i < seg.importCount; i++) names.add(seg.getImport(i).moduleKey);
        const local = program.types.localToGlobalMapOf(seg.moduleKey);
        for (let i = 1; local !== undefined && i < local.length; i++) {
          const type = program.types.getType(asProgramTypeId(local[i]!));
          if (type && "def" in type) names.add(splitDefKey(type.def).moduleKey);
        }
        for (const name of names) {
          pushTo(this.dependents, name, key);
        }
      }
    }
    const found = new Set([moduleKey]);
    for (const key of found) for (const user of this.dependents.get(key) ?? []) found.add(user);
    return found;
  }

  /** The same certified bodies used by the hot admission check. */
  inspectBodies(): MirInstance[] {
    for (const key of this.unread) this.read(key);
    const result: MirInstance[] = [];
    for (const module of this.modules.values()) {
      for (const { inst } of module.instances.values()) result.push(inst);
    }
    return result;
  }

  plan(ctx: EmissionContext, reused: ReadonlySet<string>, epoch: number, known: (symbol: string) => boolean, phase?: (name: string) => void, lib?: LibItems, refresh = false): HotPlanResult {
    try {
      return this.compare(ctx, reused, epoch, known, phase, lib, refresh);
    } catch (e) {
      if (!(e instanceof ImageError)) throw e;
      const restart = `[hot-restart] cannot read the running program (${e.message})`;
      return { restart, issue: { code: "no_image", symbol: "", message: restart, before: null, after: null } };
    }
  }

  private compare(ctx: EmissionContext, reused: ReadonlySet<string>, epoch: number, known: (symbol: string) => boolean, phase?: (name: string) => void, lib?: LibItems, refresh = false): HotPlanResult {
    const barrier = (code: string, symbol: string): HotPlanResult => {
      const restart = `[hot-restart] ${code} for ${quoted(symbol)}`;
      return { restart, issue: { code, symbol, message: restart, before: null, after: null } };
    };
    if (!this.workers.compatible(ctx.entryInitOrders)) return barrier("worker_entries", "Worker");
    const dirty = new Set(ctx.view.initOrder.filter(k => ctx.hirModules.has(k) && (!reused.has(k) || !(this.known.has(k) || this.modules.has(k)))));
    if (this.reachable !== ctx.view.reachableDefs) for (const def of ctx.view.reachableDefs ?? []) {
      if (this.reachable?.has(def)) continue;
      const mod = ctx.view.decl(def)?.moduleKey;
      if (mod && ctx.hirModules.has(mod)) dirty.add(mod);
    }
    const types = new HotTypes(ctx, this.types, [...dirty].map(k => ctx.hirModules.get(k)!));
    const next = new Map<string, ModuleSnapshot>();
    const fields: HotField<number>[] = [];
    const constants = new Map<string, MirInstance>();
    const globals = new Set<string>();
    const pending = new Set<string>();
    const fresh = new Set<string>();
    const old = new Map<string, InstanceSnapshot>();
    const current = new Map<string, InstanceSnapshot>();
    // Admission considers the union of resident and proposed edges. Only an
    // accepted generation mutates the resident reverse index.
    const proposed = new Map<string, Set<string>>();
    const callersOf = (ref: string) => new Set([...(this.callers.get(ref) ?? []), ...(proposed.get(ref) ?? [])]);
    const collect = (into: Map<string, InstanceSnapshot>, state: ModuleSnapshot) => {
      for (const [def, item] of state.instances) {
        into.set(def, item);
        for (const ref of item.refs) {
          if (!proposed.has(ref)) proposed.set(ref, new Set());
          proposed.get(ref)!.add(def);
        }
      }
    };
    const resident = (key: string, state: ModuleSnapshot) => {
      for (const [def, item] of state.instances) old.set(def, item);
      if (!dirty.has(key)) for (const [def, item] of state.instances) current.set(def, item);
    };
    const need = (key: string) => {
      const state = this.read(key);
      if (state) resident(key, state);
    };
    // Whoever can call or read what an edit changes has to be there before the callers are looked up
    const needUsers = (def: string) => {
      const owner = ctx.view.decl(def)?.moduleKey;
      if (owner !== undefined) for (const key of this.dependentsOf(owner)) need(key);
    };
    for (const key of dirty) this.read(key);
    for (const [key, state] of this.modules) resident(key, state);
    for (const key of dirty) {
      const previous = this.modules.get(key);
      const state = moduleSnapshot(ctx, key, types, this.index, previous);
      next.set(key, state);
      collect(current, state);
      const reject = (issue: Incompatibility): HotPlanResult => {
        const seg = state.segment;
        let utf8Pos: number | undefined;
        for (let i = 0; i < seg.declCount; i++) {
          const d = seg.getDecl(i);
          if (makeDefKey(seg.moduleKey, d.declPath) === issue.symbol && d.bodyNode !== 0) {
            utf8Pos = seg.posOf(d.bodyNode);
            break;
          }
        }
        const collection = issue.code === "module_init" ? changedCollection(ctx, this.modules, reused) : undefined;
        phase?.("mir");
        return { restart: issue.message, issue: { ...issue, moduleKey: key, utf8Pos, collection } };
      };
      const restart = classChange(previous, state, fields, fresh, this.guarded && ctx.hot, known);
      if (restart !== undefined) return reject(restart);
      for (const [def, item] of state.instances) {
        const prior = old.get(def);
        if (prior?.hash === item.hash && prior.signature?.signature === item.signature?.signature &&
            (!prior.signature || (item.signature && sameVector(prior.signature.captures, item.signature.captures)))) continue;
        if (item.inst.func.kind === FK_INIT && previous !== undefined) {
          const patch = prior && constantPatch(ctx.view, previous.segment, state.segment);
          if (!patch) return reject({ code: "module_init", symbol: def,
            before: prior?.hash, after: item.hash, message: `[hot-restart] module ${quoted(key)} initialization changed` });
          constants.set(def, patch.inst);
          for (const global of patch.globals) globals.add(global);
        }
        pending.add(def);
      }
    }
    // An already executed importer may have taken a snapshot of the value.
    // Same-module literal reads are folded by M1 and compared in the body digest.
    for (const global of globals) needUsers(global);
    for (const global of globals) for (const caller of callersOf(global)) {
      const item = current.get(caller);
      if (!item || !old.has(caller)) continue;
      if (item.inst.func.coroStep) return barrier("coroutine", caller);
      if (item.inst.func.kind !== FK_INIT) continue;
      const key = item.inst.module.moduleKey;
      if ((next.get(key) ?? this.modules.get(key))?.initReads.has(global)) return barrier("module_init", caller);
    }
    const slots: HotSlot<number>[] = [];
    const newSlots = new Set<string>();
    const generations = new Map(this.generations);
    const reserved = new Map(this.reserved);
    for (const cls of fresh) {
      // Private literal captures retain the old generation's constructor.
      // Nominal allocation cells instead participate in publish/rollback.
      const layout = ctx.view.classInfo(cls);
      if (globals.size && layout && !layout.literalKeys) {
        const before = this.modules.get(layout.moduleKey)?.classes.get(cls);
        if (before) for (const field of layout.fields) {
          if (!before.fields.some(f => f.name === field.name) && missingFieldAction(ctx.view, field) === "staleError")
            return barrier("required_field", field.ownerDef);
        }
      }
      if (layout?.literalKeys) {
        let allocated = false;
        for (const [def, item] of current) if (item.creates.has(cls)) {
          pending.add(def);
          allocated = true;
        }
        if (!allocated) return barrier("missing_creator", cls);
      }
      const nextGen = (reserved.get(cls) ?? 0) + 1;
      generations.set(cls, nextGen);
      reserved.set(cls, nextGen);
    }
    const changed: MirInstance[] = [];
    const bodies: HotBody<number>[] = [];
    const retained = new Set<BoundBody>();
    const archive: BoundBody[] = [];

    // Publish existing scalars before any new module can observe them.
    // Keep the full initializer in the snapshot for the next comparison.
    for (const [def, init] of constants) {
      generations.set(def, epoch);
      changed.push(init);
      bodies.push(types.body(ctx, init, this.index(def)));
    }
    // Set iteration visits newly enqueued callers, including creators of nested closures.
    for (const def of pending) {
      let item = current.get(def);
      if (!item) return barrier("missing_caller", def);
      const key = item.inst.module.moduleKey;
      const prior = old.get(def);
      if (prior && item.inst.func.kind === FK_INIT) {
        if (!constants.has(def)) return barrier("module_init", def);
        continue;
      }
      if (globals.size && prior && item.inst.func.coroStep) return barrier("coroutine", def);
      if (!next.has(key)) {
        const state = moduleSnapshot(ctx, key, types, this.index);
        next.set(key, state);
        collect(current, state);
        item = state.instances.get(def);
        if (!item) return barrier("missing_caller", def);
      }
      // A generation fork or a new literal layout can pull in an unchanged
      // caller. Rebuild that caller against the new view before publication.
      const state = next.get(key)!;
      if (item === prior) {
        const [inst] = instantiateModuleDev(ctx.view, state.mir, new Set([def]));
        if (!inst) return barrier("missing_caller", def);
        item = { ...item, inst, refs: referencesOf(ctx.view, inst).defs, certificate: types.body(ctx, inst, this.index(def)) };
        state.instances.set(def, item);
      }
      // Nothing that runs can name a definition that the image does not have
      if (prior) needUsers(def);
      const refs = [...callersOf(def)];
      const generation = reserved.get(def) ?? 0;
      let fork = item.inst.func.coroStep === true;
      if (prior?.signature && item.signature) {
        const slot = { key: this.index(def), prior: prior.signature, next: item.signature, generation,
          callers: Int32Array.from(refs, this.index),
          edges: subtypeEvidence(types.ctx, item.signature.signature, prior.signature.signature) ?? [] };
        slots.push(slot);
        fork = hotGeneration(types.ctx, slot) !== generation;
      } else if (prior && !fork) return barrier("missing_signature", def);
      if (fork) {
        if (prior?.certificate.returns.length) archive.push(prior.certificate);
        generations.set(def, generation + 1);
        reserved.set(def, generation + 1);
        for (const ref of refs) {
          if (constants.has(ref)) return barrier("module_init", ref);
          pending.add(ref);
        }
      }
      if ((fork || !prior) && item.inst.func.kind !== FK_INIT) newSlots.add(def);
      if (prior) retained.add(prior.certificate);
      for (const ref of refs) {
        const caller = old.get(ref);
        if (caller) retained.add(caller.certificate);
      }
      changed.push(item.inst);
      bodies.push(item.certificate);
    }
    phase?.("mir");
    for (const body of this.historical) {
      if (body.returns.some(r => pending.has(r.target))) retained.add(body);
    }
    const live = [...retained].map((body, i) => types.replay(body, this.indices.size + i, ctx.view, pending, generations));
    if (!checkHotPatch({ ctx: types.ctx, slots, fields, retained: live, changed: bodies })) return barrier("hot_certificate", "M4");
    const find = (def: string) => {
      const owner = ctx.view.decl(def)?.moduleKey;
      if (owner !== undefined) need(owner);
      return current.get(def);
    };
    const effect = unsafeInitializer(ctx.view, lib, changed.filter(i => i.func.kind === FK_INIT && !constants.has(i.defKey)), find);
    if (effect !== undefined) return barrier("module_init_effect", effect);
    const unit = refresh || changed.length || fresh.size ? emitReplacementUnit(ctx.view, changed, epoch, ctx.rt, ctx.native, newSlots, known, generations, this.generations, fresh, globals, ctx.sourceBytes, refresh, ctx.lineTables) : undefined;
    // First the reason that names a class: such a patch may also lack the symbol of a constructor.
    if (unit?.constructorIssue !== undefined) return barrier("constructor_read", unit.constructorIssue);
    const missing = unit?.unresolved[0];
    if (missing !== undefined) return barrier("missing_symbol", missing.symbol);
    const mainOnly = this.workers.disjoint(ctx.entryInitOrders, changed, unit ? [...unit.addedGlobals, ...unit.memberOwners, ...unit.addedClosures, ...fresh] : []);
    if (globals.size && ctx.entryInitOrders.length > 1 && !mainOnly) return barrier("worker_image", "globals");
    if (unit && (unit.registersImage || unit.memberOwners.length || unit.addedClosures.length || fresh.size) && ctx.entryInitOrders.length > 1 && !mainOnly)
      return barrier("worker_image", "lithrt_image_register");
    return {
      unit, mainOnly,
      added: unit?.added ?? [],
      modules: new Set(next.keys()),
      reserve: () => { this.reserved = reserved; },
      inspectBodies: ctx.view.inspect ? changed : undefined,
      accept: () => {
        this.reserved = reserved;
        this.reachable = ctx.view.reachableDefs;
        this.types = types;
        this.generations = generations;
        for (const body of archive) this.historical.add(body);
        for (const [key, state] of next) {
          const prior = this.modules.get(key);
          // Keep the actual resident bodies, including definitions that became
          // unreachable. Reintroducing one must compare against its live ABI.
          for (const [def, item] of prior?.instances ?? []) if (!pending.has(def)) state.instances.set(def, item);
          for (const [def, item] of state.instances) if (pending.has(def) && item.certificate.returns.length) {
            state.instances.set(def, { ...item, certificate: bindBody(item.certificate, generations) });
          }
          if (prior) this.indexCalls(prior, false);
          this.indexCalls(state, true);
          this.modules.set(key, state);
        }
      },
    };
  }
}
