import { SelectorDemands, type AccessKind } from "../../hir/types/receiver-demand.ts";
// Post-t6 DefKey closure. Declaration lookup keeps the complete cached HIR universe;
// only executable references contribute edges and initialization order.
import { PLATFORM_MODULE_TABLE } from "../spec/module-keys.ts";
import { METHOD_OWNERS, stdMembersOf, stdObjectMembersOf, stdStaticAccessorsOf } from "../../hir/shared/method-owners.ts";
import { CheckedNameHashes } from "../../hir/shared/hash.ts";
import { writeTypeEntryWords } from "../../hir/wire/type-wire.ts";
import { asLocalTypeId, asDefRef, asNodeId, asStrId, splitDefKey, splitModuleKey, type DefKey, type ModuleKey, type NodeId } from "../../hir/ids.ts";
import { forEachChild, readCallArgAt, readCallArgCount, readCallTypeArgCount, readCallTypeArgAt, readCallRecvMember } from "../../hir/tree/ops.ts";
import { DECL_CLASS, DECL_FLAG_ASYNC, DECL_FLAG_GENERATOR, DECL_FLAG_REFLECT, DECL_GETTER, DECL_METHOD, DECL_SETTER, type ReadableSeg, type TreeSeg, DECL_FIELD, DECL_FLAG_LITERAL, DECL_FLAG_STATIC } from "../../hir/tree/segment.ts";
import { entryOrders, evalRequests, moduleEvalOrder } from "./module-order.ts";
import { OPEN_ALL, OPEN_INSTANCES, OPEN_STATICS, OpenKeys, KeyFacts, isNumericName, nativeKeyOp, type KeyOwner } from "./open-keys.ts";
import { forEachDeclExecRoot } from "../shared/decl-roots.ts";
import { pureInit } from "./pure-init.ts";
import { ShadowWrites, shadowWriteOp, type ShadowWriteNames } from "./shadow-writes.ts";
import { literalFacts, liveChildren, type LiteralFacts } from "./overload-facts.ts";
import {
  ASYNC_GENERATOR_LANG, ASYNC_LANG, CHECKPOINT_LANG, WORKER_LANG, WORKER_MODULE, CHECKPOINT_LIB_CLASSES, ENTRY_LANG, GENERATOR_LANG, MODULE_START_LANG,
  RUNTIME_CALLED_MEMBERS,
} from "./implicit-lang.ts";
import { FLAG_CALL_OPEN_KEY, FLAG_SELECTOR_KEY, HK_LIT_NUM, HK_AWAIT, HK_LOCAL_GET, HK_LOCAL_SET, HK_LIT_STR, HK_BLOCK, HK_CALL_DIRECT, HK_CALL_METHOD, HK_CALL_SUPER, HK_CLOSURE, HK_GLOBAL_GET, HK_GLOBAL_SET, HK_INSTANCEOF, HK_NEW_DIRECT, HK_PROP, HK_PROP_SET, HK_SUPER_CTOR } from "../../hir/schema.ts";
import { typeEntryChildren } from "../../hir/types/type-walk.gen.ts";
import { LIT_NUMBER, TY_FUNC, TY_LIT, TY_CLASS, type TypeEntry } from "../../hir/types/types.ts";
import type { AssembledProgram, OverloadCall } from "./program.ts";
import { arrayLengthLiteral, libMemberName, stdLibKey, type StdBindTarget, type StdIndex } from "./stdlib.ts";

/** The runtime bindings' module (`lith:internal:runtime`), whose defining writes shadow-writes.ts judges. */
const RUNTIME_MODULE = "lith:internal:runtime" as ModuleKey;

/** Package name of std (ModuleKey in hir/ids.ts is `<package>:<relative path>`). */
const STD_PKG = "std";

function numericLiteral(type: TypeEntry | undefined): boolean {
  return type?.tag === TY_LIT && type.lit.kind === LIT_NUMBER;
}

// Compare local entries in ID order, using the wire writer so every non-numeric
// type edge (including cycles) and string is compared exactly. Numeric literal
// payloads affect the type pool but cannot add a class edge; a signature hash that
// contains one is a decision (literalModules).
function sameTypeEdges(a: TreeSeg, b: TreeSeg, literalsFree: boolean): boolean {
  if (a.types.size !== b.types.size) return false;
  const strings = new Map<string, number>();
  const intern = (text: string): number => {
    let id = strings.get(text);
    if (id === undefined) strings.set(text, id = strings.size);
    return id;
  };
  const left: number[] = [], right: number[] = [];
  for (let i = 1; i <= a.types.size; i++) {
    const x = a.types.getType(asLocalTypeId(i));
    const y = b.types.getType(asLocalTypeId(i));
    if (x === undefined || y === undefined) return false;
    if (literalsFree && numericLiteral(x) && numericLiteral(y)) continue;
    writeTypeEntryWords(left, x, intern);
    writeTypeEntryWords(right, y, intern);
  }
  return left.length === right.length && left.every((v, i) => v === right[i]);
}

/** Whether the previous fixed point (roots and order included) still holds for a changed segment: it is equal but for positions, or
 * only number literals differ and the previous solve decided nothing in this module by a literal's value. */
export function sameReachabilityInputs(now: TreeSeg, old: TreeSeg, previous: Reachability): boolean {
  const literalsFree = !previous.literalModules.has(now.moduleKey);
  const changed = now.changedNodes(old);
  return changed !== undefined && changed.every(n => literalsFree && now.kindOf(n) === HK_LIT_NUM && old.kindOf(n) === HK_LIT_NUM &&
    (now.typeOf(n) === old.typeOf(n) ||
      (numericLiteral(now.types.getType(now.typeOf(n))) && numericLiteral(old.types.getType(old.typeOf(n)))))) &&
    sameTypeEdges(now, old, literalsFree);
}

export interface Reachability {
  readonly overloads: readonly OverloadCall[];
  /** Modules in which a literal's value decided something: a dynamic key, a specialized allocation, an overload. */
  readonly literalModules: ReadonlySet<ModuleKey>;
  readonly defs: ReadonlySet<string>;
  /** Names the reachable code can create an own data property under on a class object (shadow-writes.ts); undefined: any. */
  readonly shadowWrites: ShadowWriteNames;
  readonly shadowWritesNumeric: boolean;
  readonly initOrder: readonly ModuleKey[];
  readonly entryInitOrders: readonly (readonly ModuleKey[])[];
  /** Replacement roots in source order. Modules without an entry retain their original roots. */
  readonly roots: ReadonlyMap<ModuleKey, readonly NodeId[]>;
  /** Modules whose top-level code runs; the rest of initOrder is compiled only (reached through types). */
  readonly executed: ReadonlySet<ModuleKey>;
}

export type NativeReachability = (def: string) => {
  readonly wrapper: string | undefined;
  readonly completion?: boolean;
} | undefined;

/**
 * The DefKey closure and the module orders, over three orthogonal edge sets:
 * - evalEdges: the source module requests of `sources` (the checker's TIR: `import`, `export … from`, literal `import()`), the only
 *   edges between program modules, in the ES InnerModuleEvaluation order; they decide which modules run and in what order, for
 *   initOrder and every Worker entry alike;
 * - reachEdges: every DefKey reference (t5's synthetic imports of member and re-exported declarations, classes named in types,
 *   sigHash sub-entries): they keep definitions and their modules compiled, never order modules against each other;
 * - preludeEdges: a reference into a std module (`stdModules`: lib implementations behind lib declarations, lang hooks), which the
 *   program loads implicitly, orders that module before the referring one; `preludeModules` start every main order
 *   and that of the Workers that use what they set up.
 * `shipped`: the modules under the std root (std: and lith:), whose sideEffects:false is taken at its word (pure-init.ts).
 */
export function reachableProgram(program: AssembledProgram, segments: ReadonlyMap<ModuleKey, TreeSeg>,
  sources: ReadonlyMap<ModuleKey, ReadableSeg>, stdModules: ReadonlySet<ModuleKey>,
  entries: readonly ModuleKey[], pureModules: ReadonlySet<ModuleKey>, shipped: ReadonlySet<ModuleKey>, std?: StdIndex, nativeReachability?: NativeReachability,
  preludeModules?: readonly ModuleKey[]): Reachability {
  const overloads: OverloadCall[] = [];
  // sigHash sub-entries (`mod#fn@<sigHash>`): each is traced on its own, through the merged body under the literal facts of its
  // resolved signature (overload-facts.ts). The merged entry is a root only if something refers to it (a widened call, a value use).
  const subEntries = new Map<string, { readonly base: DefKey; readonly caller: TreeSeg; readonly signature: number }>(); // detour-ok: worklist keys need the caller segment to resolve local signature IDs
  // `<sigHash>` is the CanonHash64 of the signature's canonical key, checked for collisions over this walk: two
  // signatures under one key would merge their specializations.
  const sigHashes = new CheckedNameHashes("sigHash");
  // std implementations of lib functions (`__lib_crypto$subtle$digest`): t5 gives their calls the resolved signature as the single
  // type argument only for a literal overload (t5-calls.ts tryStdStaticCall); a non-generic implementation has no other.
  let libFunctions: Set<string> | undefined;
  const stdLibFunctions = (): ReadonlySet<string> => {
    if (libFunctions === undefined) {
      libFunctions = new Set(); // detour-ok: index std.lib function keys for membership checks within this walk
      for (const t of std?.lib.values() ?? []) if (t.kind === "function") libFunctions.add(canonical(t.def));
    }
    return libFunctions;
  };
  const libraryMembers = stdMembersOf(std?.lib ?? new Map<string, StdBindTarget>());
  const staticAccessors = stdStaticAccessorsOf(std?.lib ?? new Map<string, StdBindTarget>());
  let objectMembers: ReadonlyMap<string, ReadonlyMap<string, StdBindTarget>> | undefined;
  const libraryObjects = (): ReadonlyMap<string, ReadonlyMap<string, StdBindTarget>> => objectMembers ??= stdObjectMembersOf(std?.lib ?? new Map<string, StdBindTarget>(),
    (def) => {
      const d = program.decls.resolveAndGet(canonical(def));
      const type = d && segments.get(d.moduleKey)?.types.getType(d.localTypeId);
      return type?.tag === TY_CLASS ? canonical(type.def) : undefined;
    },
    (cls, name) => program.decls.ownMember(cls as DefKey, name, [DECL_METHOD, DECL_GETTER, DECL_FIELD], "instance") !== undefined);
  const literalModules = new Set<ModuleKey>(); // detour-ok: a result of this solve, read only by sameReachabilityInputs
  const defs = new Set<string>();
  const work: DefKey[] = [];
  // `active`: modules whose code is compiled (they are in initOrder); `executed`: those whose top-level code also runs. A module
  // that only appears in types (a class named by an `import type`) is compiled but never evaluated, as in ES: nothing imports it.
  const active = new Set<ModuleKey>();
  const executed = new Set<ModuleKey>(); // detour-ok: reachability owns the evaluation set consumed by FrontendSession when pruning module roots
  // Defs with a reference that runs: from a root, or from a module whose top-level code runs. Other references only compile.
  const runRefs = new Set<DefKey>(); // detour-ok: local worklist state for promoting a type-only reference to an executable reference
  // reachEdges by referring module (preludeEdges are the ones into std modules, see depsOf)
  const edges = new Map<ModuleKey, Set<ModuleKey>>();
  // References made by a module's code while that module was only compiled: they run once it runs (see activate).
  const compiledRefs = new Map<ModuleKey, Set<DefKey>>(); // detour-ok: local worklist state, promoted to runRefs when the referring module runs
  const evalEdges = new Map<ModuleKey, readonly ModuleKey[]>(); // detour-ok: memo of each module's source requests (evalRequests) during this walk
  const evalDeps = (mod: ModuleKey): readonly ModuleKey[] => {
    let deps = evalEdges.get(mod);
    if (deps === undefined) {
      const source = sources.get(mod);
      if (source === undefined) throw new Error(`[ICE] reachability: module ${mod} has no source segment for its module requests`);
      evalEdges.set(mod, deps = evalRequests(source, segments));
    }
    return deps;
  };
  const roots = new Map<ModuleKey, NodeId[]>();
  // Removable initializers (pure-init.ts): the top-level writes of one binding, in source order. They are kept or dropped as one
  // group, pulled in when the binding is referenced (`let hits = 0; hits = hits + 1` must not keep only the last write).
  const initializers = new Map<string, [TreeSeg, NodeId][]>();
  const localInitializers = new Map<ModuleKey, Map<number, NodeId[]>>();
  const lazyStatements = new Map<ModuleKey, Set<NodeId>>();
  const selectors = new SelectorDemands();
  for (const key of RUNTIME_CALLED_MEMBERS) selectors.add(key, "Call");
  const selected = (name: string, kind: number): boolean =>
    selectors.get(name, "Call") !== undefined || selectors.get(name, "MethodValue") !== undefined ||
    (kind !== DECL_SETTER && selectors.get(name, "Get") !== undefined) ||
    (kind !== DECL_GETTER && selectors.get(name, "Set") !== undefined);
  // Open keys select either side of a class independently, including classes that become live later.
  let openMask = 0;
  const isOpen = (isStatic: boolean): boolean => (openMask & (isStatic ? OPEN_STATICS : OPEN_INSTANCES)) !== 0;
  // A number key that is not a literal (open-keys.ts): every member whose name is a canonical numeric name stays.
  let openNumeric = false;
  // Members of live classes not yet selected, by name: a new selector roots exactly these (no rescan of every class).
  const pendingMembers = new Map<string, [DefKey, ModuleKey, boolean, number][]>();
  const canonical = (d: string): DefKey => program.decls.canonicalDefKey(d as DefKey);
  const edge = (from: ModuleKey, to: ModuleKey): void => {
    if (from === to) return;
    let set = edges.get(from);
    if (set === undefined) edges.set(from, set = new Set());
    set.add(to);
  };
  // `direct`: the reference is the callee of a direct call, whose arguments open-keys.ts sees; any other reference escapes.
  const add = (d: string, from?: ModuleKey, direct = false, typeOnly = false): void => {
    const key = canonical(d);
    if (!direct) { keys.escape(key); shadows.keys.escape(key); }
    const target = splitDefKey(key).moduleKey;
    if (from !== undefined && !typeOnly) edge(from, target);
    if (!typeOnly && !runRefs.has(key)) {
      if (from === undefined || executed.has(from)) {
        if (defs.has(key)) { runRef(key); return; }
        runRefs.add(key);
      } else {
        let refs = compiledRefs.get(from);
        if (refs === undefined) compiledRefs.set(from, refs = new Set());
        refs.add(key);
      }
    }
    if (defs.has(key)) return;
    defs.add(key); work.push(key);
  };
  // `key` becomes a reference that runs after it was added (popped, or still pending in `work`): run its module and its
  // initializer group now (a pending def does both again when popped, idempotently).
  const runRef = (key: DefKey): void => {
    if (runRefs.has(key)) return;
    runRefs.add(key);
    const target = splitDefKey(key).moduleKey;
    if (active.has(target)) activate(target);
    runInitializers(key);
  };
  // Initializer groups (pure-init.ts) of a binding: rooted, and their writing module run, only for a reference
  // that runs. A binding reached only to compile code (a static field of a class named in a type) keeps its module unevaluated.
  const runInitializers = (key: DefKey): void => {
    const group = initializers.get(key);
    if (group === undefined) return;
    initializers.delete(key);
    for (const [seg, n] of group) { activate(seg.moduleKey); roots.get(seg.moduleKey)!.push(n); walk(seg, n, true); }
  };
  const hook = (name: string, from?: ModuleKey): void => {
    const target = std?.lang.get(name);
    if (target !== undefined) add(target.def, from);
  };
  const checkpointLang = std?.lang.get(CHECKPOINT_LANG);
  const checkpointDef = checkpointLang === undefined ? undefined : canonical(checkpointLang.def);
  const memberRoots = (cls: DefKey): void => {
    const decl = program.decls.resolveAndGet(cls);
    if (decl === undefined) return;
    const clsInfo = program.classes.getClass(cls);
    const literal = ((clsInfo?.flags ?? 0) & DECL_FLAG_LITERAL) !== 0;
    const inheritsReflect = (name: string, staticBit: number): boolean => {
      for (const anc of clsInfo?.ancestorChain ?? []) {
        const ancDecl = program.decls.resolveAndGet(anc);
        if (ancDecl === undefined) continue;
        for (const aid of program.decls.membersOf(ancDecl.id)) {
          const am = program.decls.getDecl(aid)!;
          if (am.name === name && (am.flags & DECL_FLAG_STATIC) === staticBit && (am.flags & DECL_FLAG_REFLECT) !== 0) return true;
        }
      }
      return false;
    };
    const wait = (name: string, def: DefKey, isStatic: boolean, kind: number): void => {
      let waiting = pendingMembers.get(name);
      if (waiting === undefined) pendingMembers.set(name, waiting = []);
      waiting.push([def, decl.moduleKey, isStatic, kind]);
    };
    for (const [name, target] of libraryObjects().get(cls) ?? []) {
      if (target.kind !== "function") continue;
      if (isOpen(false) || selected(name, DECL_METHOD)) add(target.def, decl.moduleKey);
      else wait(name, target.def, false, DECL_METHOD);
    }
    for (const id of program.decls.membersOf(decl.id)) {
      const m = program.decls.getDecl(id)!;
      const isStatic = (m.flags & DECL_FLAG_STATIC) !== 0;
      const reflected = (m.flags & DECL_FLAG_REFLECT) !== 0;
      if (reflected && (m.kind === DECL_METHOD || (isStatic && (m.kind === DECL_FIELD || m.kind === DECL_GETTER)))) {
        // `@reflect` trampolines read through the global `@lith_pget.<name>` table (m5-reflect.ts reflectReadNames).
        selector(m.name, true);
      }
      if ((m.kind === DECL_FIELD && isStatic) || literal || isOpen(isStatic) || selected(m.name, m.kind)
          || (openNumeric && isNumericName(m.name))
          || reflected || inheritsReflect(m.name, m.flags & DECL_FLAG_STATIC)) {
        add(m.defKey, decl.moduleKey);
        continue;
      }
      wait(m.name, m.defKey, isStatic, m.kind);
    }
  };
  const openMembers = (mask: number): void => {
    openMask = mask;
    for (const [name, waiting] of pendingMembers) {
      const rest = waiting.filter(([def, mod, isStatic]) => {
        if (!isOpen(isStatic)) return true;
        add(def, mod);
        return false;
      });
      if (rest.length === 0) pendingMembers.delete(name); else pendingMembers.set(name, rest);
    }
  };
  const openNumericKeys = (): void => {
    if (openNumeric) return;
    openNumeric = true;
    for (const name of [...pendingMembers.keys()]) if (isNumericName(name)) selector(name);
  };
  const selector = (name: string, builtinDispatch = false, access: AccessKind = "MethodValue"): void => {
    if (builtinDispatch) {
      const member = libMemberName(name);
      if (member !== undefined) {
        for (const owner of METHOD_OWNERS) {
          // A call on a number, a boolean or a bigint is bound by the type of the receiver (t5-stdbind.ts); only a read looks the function up by name.
          if (access === "Call" && (owner === "Number" || owner === "Boolean" || owner === "BigInt")) continue;
          const builtin = libraryMembers.get(owner)?.get(member);
          if (builtin?.kind === "function") add(builtin.def);
        }
        const computed = staticAccessors.get(member);
        if (access === "Get" && computed !== undefined) add(computed.def);
      }
    }
    if (selectors.get(name, access) !== undefined) return;
    selectors.add(name, access);
    const waiting = pendingMembers.get(name);
    if (waiting === undefined) return;
    const rest = waiting.filter(([def, mod, , kind]) => {
      if (!selected(name, kind)) return true;
      add(def, mod);
      return false;
    });
    if (rest.length === 0) pendingMembers.delete(name);
    else pendingMembers.set(name, rest);
  };
  const toStringLang = std?.lang.get("toString");
  const ownKeys = std?.lib.get("Object.keys");
  const keyFacts = new KeyFacts(canonical, toStringLang && canonical(toStringLang.def), ownKeys && canonical(ownKeys.def),
    (callee) => {
      const d = program.decls.resolveAndGet(callee);
      return d !== undefined && (d.kind === DECL_METHOD || d.kind === DECL_GETTER || d.kind === DECL_SETTER) && (d.flags & DECL_FLAG_STATIC) === 0;
    });
  const keys = new OpenKeys((name) => selector(name), openNumericKeys, openMembers, keyFacts);
  const shadows = new ShadowWrites(program, segments, keyFacts);
  // The shadow probes t5 emits (shadow-writes.ts): only their keys can be shadowed in a way the program observes.
  const arrayCtor = std?.lib.get(stdLibKey("Array", "new"))?.def;
  const shadowReadDef = std?.lang.get("shadowRead");
  const isShadowRead = (seg: TreeSeg, call: NodeId): boolean =>
    shadowReadDef !== undefined && canonical(seg.resolveDefKey(asDefRef(seg.slotA(call)))) === canonical(shadowReadDef.def);
  const shadowProbes = new Set<DefKey>([std?.lang.get("shadowRead"), std?.lang.get("shadowed")].flatMap(t => t === undefined ? [] : [canonical(t.def)]));
  const visitedTypes = new Map<ModuleKey, Set<number>>();
  // Nominal classes a type mentions anywhere (the generated walker sees `this: C`, tuples, rows, signatures).
  // Native signatures are included too. For example, Array<SharedArrayBuffer> retains the
  // shared buffer layout and its BufferState field even when the application never constructs one.
  const visitType = (seg: TreeSeg, id: number): void => {
    let seen = visitedTypes.get(seg.moduleKey);
    if (seen === undefined) visitedTypes.set(seg.moduleKey, seen = new Set());
    if (seen.has(id)) return;
    seen.add(id);
    const t = seg.types.getType(id as Parameters<TreeSeg["types"]["getType"]>[0]);
    if (t === undefined) return;
    // Naming a class in a type is not an executable reference: it compiles the class but neither orders nor runs its module
    // (`import type` is erased). std classes are lib globals whose module the platform loads; they keep the edge.
    if (t.tag === TY_CLASS) add(t.def, seg.moduleKey, false, splitModuleKey(splitDefKey(canonical(t.def)).moduleKey).pkg !== STD_PKG);
    for (const child of typeEntryChildren(t)) visitType(seg, child);
  };
  const walk = (seg: TreeSeg, root: NodeId, moduleBody = false, owner?: KeyOwner, facts?: LiteralFacts): void => {
    const seen = new Set<NodeId>();
    const stack = [root];
    while (stack.length > 0) {
      const n = stack.pop()!;
      if (n === 0 || seen.has(n)) continue;
      seen.add(n);
      const k = seg.kindOf(n);
      if (moduleBody && k === HK_AWAIT) {
        hook(MODULE_START_LANG, seg.moduleKey);
        for (const name of ASYNC_LANG) hook(name, seg.moduleKey);
        hook(CHECKPOINT_LANG, seg.moduleKey);
      }
      // Only string literals tagged by t5 as flowing into dynamic property / reflection keys act as selectors.
      if (k === HK_LIT_STR && (seg.flagsOf(n) & FLAG_SELECTOR_KEY) !== 0) selector(seg.strings.get(asStrId(seg.slotA(n))));
      if (k === HK_LOCAL_GET || k === HK_LOCAL_SET) {
        const pending = localInitializers.get(seg.moduleKey);
        const binding = k === HK_LOCAL_GET ? seg.slotA(n) : seg.slotB(n);
        const group = pending?.get(binding);
        if (group !== undefined) {
          pending!.delete(binding);
          for (const init of group) { roots.get(seg.moduleKey)!.push(init); walk(seg, init, true); }
        }
      }
      visitType(seg, seg.typeOf(n));
      const ref = k === HK_CALL_DIRECT || k === HK_NEW_DIRECT || k === HK_CLOSURE || k === HK_GLOBAL_GET ? seg.slotA(n)
        : k === HK_GLOBAL_SET || k === HK_INSTANCEOF ? seg.slotB(n)
        : k === HK_CALL_SUPER || k === HK_SUPER_CTOR ? readCallRecvMember(seg, n) : 0;
      if (k === HK_CALL_DIRECT) {
        const direct = seg.resolveDefKey(asDefRef(ref));
        const callee = canonical(direct);
        keys.call(owner, seg, n, callee);
        shadows.keys.call(owner, seg, n, callee);
        if (shadowProbes.has(callee)) {
          const key = readCallArgCount(seg, n) > 1 ? asNodeId(readCallArgAt(seg, n, 1)) : 0 as NodeId;
          if (key !== 0 && seg.kindOf(key) === HK_LIT_STR) shadows.probe(seg.strings.get(asStrId(seg.slotA(key))));
        }
        if (direct === arrayCtor) literalModules.add(seg.moduleKey);
        let specialized = direct === arrayCtor && arrayLengthLiteral(seg, n) !== undefined;
        if (!specialized && readCallTypeArgCount(seg, n) === 1 && (PLATFORM_MODULE_TABLE.get(splitDefKey(callee).moduleKey)?.visibility === "public" ||
            stdLibFunctions().has(callee))) {
          const site = readCallTypeArgAt(seg, n, 0);
          const decl = program.decls.resolveAndGet(callee);
          const impl = decl && segments.get(decl.moduleKey)?.types.getType(decl.localTypeId);
          if (impl?.tag === TY_FUNC && impl.signatures.length === 1 && !impl.signatures[0]!.typeParams.length && seg.types.getType(site)?.tag === TY_FUNC) {
            literalModules.add(seg.moduleKey); // the hash covers the literal types of the signature
            const key = callee + "@" + sigHashes.hash(seg.types.canonKeyOf(site));
            overloads.push({ caller: seg.moduleKey, node: n, base: callee, key, signature: site });
            if (!defs.has(key)) subEntries.set(key, { base: callee, caller: seg, signature: site });
            add(key, seg.moduleKey, true);
            specialized = true;
          }
        }
        if (!specialized) add(callee, seg.moduleKey, true);
        if ((seg.flagsOf(n) & FLAG_CALL_OPEN_KEY) !== 0) keys.nativeUse(owner, seg, n, nativeKeyOp(splitDefKey(callee).declPath));
        // every defining write, flagged or not (objectSpreadSet runs no member, so t5 does not flag it)
        const target = splitDefKey(direct);
        if (target.moduleKey === RUNTIME_MODULE && shadowWriteOp(target.declPath)) shadows.keys.nativeUse(owner, seg, n, OPEN_ALL);
      } else if (ref !== 0) add(seg.resolveDefKey(asDefRef(ref)), seg.moduleKey);
      if (k === HK_CALL_METHOD) selector(seg.strings.get(asStrId(readCallRecvMember(seg, n))), true, "Call");
      if (k === HK_PROP) {
        selector(seg.strings.get(asStrId(seg.slotB(n))), true, "Get");
      }
      if (k === HK_PROP_SET) selector(seg.strings.get(asStrId(seg.slotA(n))), false, "Set");
      shadows.node(owner, seg, n);
      const live = facts === undefined ? undefined : liveChildren(seg, n, facts);
      if (live !== undefined) { for (const c of live) stack.push(c); continue; }
      forEachChild(seg, n, (c) => stack.push(c));
    }
  };
  const flatten = (seg: TreeSeg, n: NodeId, out: NodeId[]): void => {
    if (seg.kindOf(n) === HK_BLOCK && seg.flagsOf(n) === 0) forEachChild(seg, n, (c) => flatten(seg, c, out));
    else out.push(n);
  };
  const statements = new Map<ModuleKey, NodeId[]>();
  for (const [mod, seg] of segments) {
    const stmts: NodeId[] = [];
    for (const n of seg.roots) flatten(seg, asNodeId(n), stmts);
    statements.set(mod, stmts);
    const pure = pureModules.has(mod);
    const locals = new Map<number, NodeId[]>();
    localInitializers.set(mod, locals);
    const lazy = new Set<NodeId>();
    lazyStatements.set(mod, lazy);
    for (const n of stmts) {
      const init = pureInit(seg, n, program, segments, stdModules, shipped, pure);
      if (init === undefined) continue;
      if ("global" in init.target) {
        lazy.add(n);
        const chain = initializers.get(init.target.global);
        if (chain === undefined) initializers.set(init.target.global, [[seg, n]]);
        else chain.push([seg, n]);
      } else if (init.declares) {
        lazy.add(n);
        locals.set(init.target.local, [n]);
      } else {
        // a later write of a local whose declaration is itself a root stays a root
        const group = locals.get(init.target.local);
        if (group !== undefined) { lazy.add(n); group.push(n); }
      }
    }
  }
  const include = (mod: ModuleKey): TreeSeg | undefined => {
    const seg = segments.get(mod);
    if (seg !== undefined && !active.has(mod)) { active.add(mod); roots.set(mod, []); }
    return seg;
  };
  const activate = (mod: ModuleKey): void => {
    if (executed.has(mod)) return;
    const seg = include(mod);
    if (seg === undefined) return;
    executed.add(mod);
    // What its code referenced while it was only compiled now runs too.
    const refs = compiledRefs.get(mod);
    if (refs !== undefined) { compiledRefs.delete(mod); for (const key of refs) runRef(key); }
    const checkpoint = std?.lang.get(CHECKPOINT_LANG);
    if (checkpoint !== undefined && splitDefKey(checkpoint.def).moduleKey === mod) hook(CHECKPOINT_LANG, mod);
    for (const dep of evalDeps(mod)) if (!pureModules.has(dep)) activate(dep);
    for (const n of statements.get(mod) ?? []) {
      if (lazyStatements.get(mod)?.has(n) === true) continue;
      roots.get(mod)!.push(n); walk(seg, n, true);
    }
  };
  for (const mod of preludeModules ?? []) activate(mod);
  for (const mod of entries) activate(mod);
  for (const id of program.entryExports) { const d = program.decls.getDecl(id); if (d !== undefined) add(d.defKey); }
  for (const t of program.testCases) add(t.defKey);
  for (const name of ENTRY_LANG) for (const mod of entries) hook(name, mod);
  while (work.length > 0) {
    const key = work.pop()!;
    // The program has one checkpoint and every isolate runs it after each job: its module's state is initialized in every entry,
    // also one whose own modules use no promise. (The order of a program with one entry holds every module already.)
    if (key === checkpointDef && program.entryModules.length > 1) for (const mod of entries) hook(CHECKPOINT_LANG, mod);
    const sub = subEntries.get(key);
    const d = program.decls.resolveAndGet(sub?.base ?? key);
    if (d === undefined) continue;
    if (runRefs.has(key)) activate(d.moduleKey); else include(d.moduleKey);
    if (d.moduleKey === WORKER_MODULE) for (const mod of entries) hook(WORKER_LANG, mod);
    const native = nativeReachability?.(sub?.base ?? key);
    if (native?.completion) hook("nativeCompletion", d.moduleKey);
    if (native?.wrapper !== undefined) hook(native.wrapper, d.moduleKey);
    // Weak references need job-end cleanup even without promises: the runtime safepoint
    // drains queued finalizers through lithprog_checkpoint before it can return.
    if (CHECKPOINT_LIB_CLASSES.some((name) => std?.lib.get(name)?.def === key)) hook(CHECKPOINT_LANG, d.moduleKey);
    // The writing module may differ from the declaring one (`C.count = …` on an imported class's static field).
    if (runRefs.has(key)) runInitializers(key);
    if (d.kind === DECL_CLASS) {
      const cls = program.classes.getClass(key);
      if (cls?.superDef !== undefined) add(cls.superDef, d.moduleKey);
      if (cls?.ctorDeclId !== undefined) add(program.decls.getDecl(cls.ctorDeclId)!.defKey, d.moduleKey);
      for (const field of cls?.fields ?? []) {
        const owner = segments.get(field.ownerModule);
        if (owner !== undefined) visitType(owner, field.localTypeId);
      }
      memberRoots(key);
    }
    const async = (d.flags & DECL_FLAG_ASYNC) !== 0;
    const gen = (d.flags & DECL_FLAG_GENERATOR) !== 0;
    const hooks = async && gen ? ASYNC_GENERATOR_LANG : async ? ASYNC_LANG : gen ? GENERATOR_LANG : [];
    for (const name of hooks) hook(name, d.moduleKey);
    if (async) hook(CHECKPOINT_LANG, d.moduleKey);
    const seg = segments.get(d.moduleKey);
    if (seg !== undefined) {
      visitType(seg, d.localTypeId);
      const roots = { parameterInit: d.declIndex < 0 ? asNodeId(0) : seg.getDecl(d.declIndex).parameterInit, bodyNode: d.bodyNode };
      const def = sub?.base ?? key;
      const owner: KeyOwner | undefined = d.declIndex < 0 ? undefined : { def, seg, declIndex: d.declIndex, roots };
      let facts: LiteralFacts | undefined;
      // An async function or generator body runs in its step closure `<decl>@step` (m1-lower-coro), which every sigHash sub-entry
      // shares unspecialized: only the starter is cloned and m3-instantiate folds nothing in the step, so its branches stay live
      // and the walk decides none of them (the walk may decide less than MIR folds, never more).
      if (sub !== undefined && owner !== undefined && !async && !gen) {
        facts = literalFacts(sub.caller, sub.signature, seg, d.declIndex, keyFacts.localsOf(owner).written, roots, isShadowRead);
        if (facts !== undefined) literalModules.add(d.moduleKey);
      }
      forEachDeclExecRoot(roots, (root, phase) => walk(seg, root, false, owner, phase === "body" ? facts : undefined));
    }
  }
  // Restore source statement order after the symbol worklist, then the one module DFS (module-order.ts) for every order: a
  // module's evalEdges in source order first (ES InnerModuleEvaluation), then its preludeEdges in first-reference order.
  // reachEdges between program modules never order them: in a cycle they would reverse the post-order.
  for (const [mod, list] of roots) {
    // Leave ordinary executed modules intact unless they too have conditional initializers.
    if (executed.has(mod) && !pureModules.has(mod) && !lazyStatements.get(mod)?.size) {
      roots.delete(mod);
      continue;
    }
    const kept = new Set(list);
    roots.set(mod, (statements.get(mod) ?? []).filter(n => kept.has(n)));
  }
  const depsOf = (mod: ModuleKey): readonly ModuleKey[] => {
    const out = [...evalDeps(mod)];
    for (const d of edges.get(mod) ?? []) if (stdModules.has(d)) out.push(d);
    return out;
  };
  // The DFS walks the whole source module graph and keeps only compiled modules: a module that is not compiled (a re-export-only
  // index of a sideEffects:false package, whose re-exported definitions resolve to their declaring modules) still requests its
  // modules in source order, as in ES, so cutting the walk there would order what it requests after its importers.
  const inOrder = (starts: readonly ModuleKey[]): ModuleKey[] =>
    moduleEvalOrder(starts, depsOf, (mod) => segments.has(mod)).filter((mod) => active.has(mod));
  // The checkpoint also runs after an entry whose first module throws, so the state of its module comes before all others.
  const checkpointModule = checkpointDef === undefined ? undefined : splitDefKey(checkpointDef).moduleKey;
  const orderFrom = (starts: readonly ModuleKey[]): ModuleKey[] => {
    const order = inOrder(starts);
    return checkpointModule !== undefined && order.includes(checkpointModule) ? inOrder([checkpointModule, ...starts]) : order;
  };
  const workers = program.entryModules.slice(1);
  const mainEntries = entries.filter(mod => !workers.includes(mod));
  const prelude = preludeModules ?? [];
  // Modules activated only through symbols no entry imports (entry exports, test cases) follow, in activation order.
  const order = orderFrom([...prelude, ...entries, ...active]);
  const refersTo = (setup: ModuleKey): ModuleKey[] => [...edges.get(setup) ?? []].filter(mod => !stdModules.has(mod));
  const entryInitOrders = program.entryModules.length === 1 ? [order] : entryOrders(program.entryModules, mainEntries, prelude, refersTo, orderFrom);
  const shadowWrites = shadows.result();
  for (const traced of [keys.tracedModules, shadows.keys.tracedModules]) for (const mod of traced) literalModules.add(mod);
  return { overloads, literalModules, defs, roots, initOrder: order,
    entryInitOrders, executed, shadowWrites: shadowWrites.names, shadowWritesNumeric: shadowWrites.numeric };
}
