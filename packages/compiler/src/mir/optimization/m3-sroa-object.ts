// Scalar replacement of objects. A fresh instance has no aliases until something other than a slot
// access uses it. Count *all* operands, including stored values and edges.
import type { MirBody } from "../ir/body.ts";
import { type CfgInfo, computeCfg, computeUseCounts, dominates } from "../analysis/derived.ts";
import type { AllocationFates } from "../analysis/escape-report.ts";
import type { MirInstance } from "./m3-instantiate.ts";
import { stackRanks } from "./m3-stack-reuse.ts";
import { isMachineRep } from "../legalization/m4-legalize-rep.ts";
import { shapeAccess } from "../legalization/m4-lower-open-poly.ts";
import { fieldStorageRep } from "../ir/object-layout.ts";
import {
  F_CTOR_STORE, OP_CONVERT_WIDEN, REP_REF, OP_CLASS_NEW, OP_CLOSURE_MAKE, OP_CONVERT_CHECK, OP_CORO_SAVE, OP_ENV_GET, OP_ENV_SET,
  OP_FIELD_GET, OP_FIELD_SET, OP_OBJ_NEW, OP_PROP_GET, OP_PROP_SET, REP_VALUE, VK_BLOCK_PARAM, VK_INST,
} from "../ir/ops.ts";
import { isSubtypeOf } from "../../hir/types/subtype-driver.ts";
import { subtypeCtxOf, type ClassView, type ProgramView } from "../ir/program-view.ts";
import type { ProvenNarrow } from "../facts/release-facts.ts";
import { classDefOf, repOfType } from "../ir/type-class.ts";

interface Candidate {
  inst: MirInstance;
  alloc: number;
  cls: ClassView | undefined;
  initial: Map<string, number>;
  accesses: Map<number, string>;
  widen: number[];
  captures: number[];
}

// A literal class can enter an environment through a structural widening.
// Check and count the same edge: never skip over an unexamined conversion.
function captureSource(view: ProgramView, body: MirBody, v: number): number {
  if (body.valueKind(v) !== VK_INST) return v;
  const d = body.valueDef(v);
  if (body.op(d) !== OP_CONVERT_WIDEN) return v;
  const rep = repOfType(view.types, body.valueType(v));
  return rep === REP_REF || rep === REP_VALUE ? body.a(d) : v;
}

function suspended(inst: MirInstance): boolean {
  const { body, coroStep } = inst.func;
  return !!coroStep || body.blockOrder().some(b => body.instsOf(b).some(i => body.op(i) === OP_CORO_SAVE));
}

function candidates(view: ProgramView, inst: MirInstance, bases: ReadonlySet<string>, narrow: () => ProvenNarrow,
    drilling: boolean): Map<number, Candidate> {
  const { body } = inst.func;
  const mod = inst.module;
  const objects = new Map<number, Candidate>();
  if (suspended(inst)) return objects;
  const rank = stackRanks(body);
  let cfg: CfgInfo | undefined;
  let proven: ProvenNarrow | undefined;
  const blocks = body.blockOrder();
  for (const b of blocks) for (const i of body.instsOf(b)) {
    const op = body.op(i);
    if (op !== OP_OBJ_NEW && op !== OP_CLASS_NEW) continue;
    let cls: ClassView | undefined;
    const initial = new Map<string, number>();
    if (op === OP_OBJ_NEW) {
      const names = mod.shapeNames(body.fixOperand(i, 0));
      const args = body.listOperands(i);
      if (names.length !== args.length) continue;
      names.forEach((name, k) => initial.set(name, args[k]!));
      if (initial.size !== args.length) continue;
    } else {
      cls = view.classInfo(view.canonical(mod.def(body.a(i))));
      if (!cls || bases.has(cls.defKey) || cls.fields.some(f => f.inherited || f.mixed)) continue;
    }
    objects.set(body.result(i), { inst, alloc: i, cls, initial, accesses: new Map(), widen: [], captures: [] });
  }
  if (!objects.size) return objects;
  const uses = computeUseCounts(body);
  for (const b of blocks) for (const i of body.instsOf(b)) {
    const op = body.op(i);
    if (op === OP_CONVERT_WIDEN) {
      objects.get(captureSource(view, body, body.result(i)))?.widen.push(i);
      continue;
    }
    if (drilling && op === OP_CLOSURE_MAKE) {
      body.listOperands(i).forEach(v => objects.get(captureSource(view, body, v))?.captures.push(i));
      continue;
    }
    if (op !== OP_FIELD_GET && op !== OP_FIELD_SET && op !== OP_PROP_SET) continue;
    const v = body.a(i);
    const c = objects.get(v);
    if (!c || (drilling && rank(body.instBlock(c.alloc), b) < 0)) continue;
    // A present shape key is a plain slot, including prop.set which is
    // otherwise lowered only after stack promotion.
    const name = mod.string(body.fixOperand(i, op === OP_PROP_SET ? 0 : 1));
    if (!c.cls) {
      if (!shapeAccess(mod, body, i, body.fixOperand(c.alloc, 0)) || (drilling && op !== OP_FIELD_GET)) continue;
    } else {
      if (op === OP_PROP_SET || body.fixOperand(i, 0) < 0) continue;
      const owner = view.classInfo(view.canonical(mod.def(body.fixOperand(i, 0))));
      const f = owner?.fields.find(field => field.name === name);
      if (!f || !c.cls.fields.some(x => x.slot === f.slot && x.name === name) ||
          c.cls.fields.some(x => x.name === name && x.slot !== f.slot)) continue;
      const rep = fieldStorageRep(view, f);
      if (isMachineRep(rep)) continue;
      if (op === OP_FIELD_SET) {
        const value = body.fixOperand(i, 2);
        // Never erase a possibly throwing store conversion.
        if (rep !== REP_VALUE && (!(proven ??= narrow())(value) || repOfType(view.types, body.valueType(value)) !== rep)) continue;
        if (drilling) {
          // Hidden captures are initialized by the literal expression
          // immediately after its constructor (t6-closures).
          const initialization = (body.flags(i) & F_CTOR_STORE) !== 0 || (f.hidden && c.cls.literalKeys !== undefined);
          if (!initialization || c.initial.has(name)) continue;
          c.initial.set(name, value);
        }
      }
    }
    c.accesses.set(i, name);
  }
  for (const [v, c] of objects) {
    const widenedUses = c.widen.reduce((n, i) => n + (uses.get(body.result(i)) ?? 0), 0);
    if ((uses.get(v) ?? 0) + widenedUses !== c.accesses.size + c.captures.length + c.widen.length) {
      objects.delete(v);
      continue;
    }
    if (!drilling) continue;
    const initialized = (make: number): boolean => {
      const b = body.instBlock(make);
      if (rank(body.instBlock(c.alloc), b) < 0) return false;
      for (const i of c.accesses.keys()) {
        if (body.op(i) !== OP_FIELD_SET) continue;
        const from = body.instBlock(i);
        if (from === b) {
          const order = body.instsOf(b);
          if (order.indexOf(i) >= order.indexOf(make)) return false;
        } else if (!dominates(cfg ??= computeCfg(body), from, b)) return false;
      }
      return true;
    };
    if (!c.captures.length || !c.captures.every(initialized)) objects.delete(v);
  }
  return objects;
}

// Walk backwards only for live slots. Reserve the join before following
// its backedges, but change no MIR until every incoming value is known.
// A handler observes the state at the throwing instruction, not block exit.
function promote(view: ProgramView, c: Candidate, cfg: CfgInfo, fates?: AllocationFates): boolean {
  const body = c.inst.func.body;
  const origin = body.instBlock(c.alloc);
  interface Join { block: number; name: string; args: (number | Join)[]; type: number; param?: number }
  const joins = new Map<number, Map<string, Join>>();
  const pending: Join[] = [];
  const stores = new Map<number, Map<string, number>>([[origin, c.initial]]);
  const reads = new Map<number, number | Join>();
  const entry = (block: number, name: string, type: number): Join | undefined => {
    if (block === origin) return undefined;
    const slots = joins.get(block) ?? new Map<string, Join>();
    let j = slots.get(name);
    if (!j) {
      j = { block, name, args: [], type };
      pending.push(j);
      slots.set(name, j);
      joins.set(block, slots);
    }
    return j;
  };
  // Propagate the read type backwards. Check each incoming store, including
  // backedges, before committing any block parameters or edges.
  const valueOf = (block: number, name: string, to: number): number | Join | undefined => {
    const value = stores.get(block)?.get(name) ?? entry(block, name, to);
    if (value === undefined) return undefined;
    const from = typeof value === "number" ? body.valueType(value) : value.type;
    return from === to || (from > 0 && to > 0 && classDefOf(view.types, from) === classDefOf(view.types, to) &&
      isSubtypeOf(subtypeCtxOf(view), from, to)) ? value : undefined;
  };
  // accesses is in instruction order within each block. A read before a
  // local store refers to the entry even when that store feeds a backedge.
  for (const [i, name] of c.accesses) {
    const b = body.instBlock(i);
    const state = stores.get(b) ?? new Map<string, number>();
    if (body.op(i) === OP_FIELD_GET) {
      const value = valueOf(b, name, body.valueType(body.result(i)));
      if (value === undefined) return false;
      reads.set(i, value);
    } else {
      state.set(name, body.fixOperand(i, body.op(i) === OP_PROP_SET ? 1 : 2));
      stores.set(b, state);
    }
  }
  for (const j of pending) {
    const preds = cfg.preds.get(j.block);
    if (!preds?.length) return false;
    for (const p of preds) {
      if (body.unwindBlock(p) === j.block) return false;
      const value = valueOf(p, j.name, j.type);
      if (value === undefined) return false;
      j.args.push(value);
    }
  }
  const merges = pending.filter(j => j.args.length > 1);
  for (const j of merges) {
    j.param = body.newValue(VK_BLOCK_PARAM, j.type, j.block);
    body.setBlockParams(j.block, [...body.blockParams(j.block), j.param]);
  }
  const operand = (v: number | Join): number => {
    while (typeof v !== "number") v = v.param ?? v.args[0]!;
    return v;
  };
  for (const j of merges) {
    cfg.preds.get(j.block)!.forEach((p, k) => body.setEdges(p, body.edges(p).map(e =>
      e.target === j.block ? { target: e.target, args: [...e.args, operand(j.args[k]!)] } : e)));
  }
  for (const i of c.widen) body.removeInst(i);
  for (const i of c.accesses.keys()) {
    const read = reads.get(i);
    if (read !== undefined) {
      const v = operand(read);
      const t = body.valueType(body.result(i));
      // Keep boxed consumers boxed. Never insert a checked unbox at a
      // read of a Value slot: the first narrow consumer owns that check.
      if (body.valueType(v) !== t && repOfType(view.types, t) === REP_VALUE) {
        body.setOp(i, OP_CONVERT_WIDEN, 0);
        body.setB(i, t);
        body.setA(i, v);
        continue;
      }
      body.makeAlias(body.result(i), v);
    }
    body.removeInst(i);
  }
  fates?.scalarReplaced(body.result(c.alloc));
  body.removeInst(c.alloc);
  return true;
}

export function scalarReplaceObjects(view: ProgramView, inst: MirInstance, bases: ReadonlySet<string>,
    narrow: () => ProvenNarrow, fates?: AllocationFates): number {
  let count = 0;
  const objects = candidates(view, inst, bases, narrow, false);
  if (objects.size === 0) return 0;
  const cfg = computeCfg(inst.func.body);
  for (const c of objects.values()) if (promote(view, c, cfg, fates)) count++;
  return count;
}

interface Site { parent: MirInstance; make: number }

// All makers of a DefKey share a single environment layout. Rebuild this
// index after inlining: a copied maker is a separate construction site.
function makers(view: ProgramView, funcs: ReadonlyMap<string, MirInstance>): Map<MirInstance, Site[]> {
  const sites = new Map<MirInstance, Site[]>();
  const blocked = new Set<MirInstance>();
  for (const parent of funcs.values()) {
    const { body, env } = parent.func;
    for (const b of body.blockOrder()) for (const i of body.instsOf(b)) {
      const op = body.op(i);
      if (op === OP_CLOSURE_MAKE) {
        const target = funcs.get(view.canonical(parent.module.def(body.a(i))));
        if (!target || target.func.env < 0 || target.func.coroStep) continue;
        const list = sites.get(target) ?? [];
        list.push({ parent, make: i });
        sites.set(target, list);
      } else if (op === OP_ENV_SET || (op === OP_ENV_GET && body.a(i) !== env)) {
        // Recursive self patches and residual environment reads in an
        // inlined callback must keep their original layout.
        const v = body.a(i);
        if (body.valueKind(v) !== VK_INST || body.op(body.valueDef(v)) !== OP_CLOSURE_MAKE) return new Map();
        const target = funcs.get(view.canonical(parent.module.def(body.a(body.valueDef(v)))));
        if (target) blocked.add(target);
      }
    }
  }
  for (const target of blocked) sites.delete(target);
  return sites;
}

interface Projection { remove: number[]; reads: Map<number, string> }

function projection(view: ProgramView, target: MirInstance, slot: number, c: Candidate): Projection | undefined {
  const { body, env } = target.func;
  const uses = computeUseCounts(body);
  const remove: number[] = [];
  const reads = new Map<number, string>();
  const insts = computeCfg(body).rpo.flatMap(b => body.instsOf(b));
  const receivers = new Set<number>();
  for (const i of insts) if (body.op(i) === OP_ENV_GET && body.a(i) === env && body.b(i) === slot) {
    remove.push(i);
    receivers.add(body.result(i));
  }
  // Specialization and the inliner can each insert a receiver check.
  // Only the exact class of this allocation proves the check redundant.
  for (const i of insts) {
    if (!receivers.has(body.a(i))) continue;
    const op = body.op(i);
    if (op === OP_CONVERT_CHECK && c.cls && classDefOf(view.types, body.valueType(body.result(i))) === c.cls.defKey) {
      remove.push(i);
      receivers.add(body.result(i));
    } else if (op === OP_FIELD_GET || (op === OP_PROP_GET && !c.cls)) {
      // An env.get of a plain shape is opaque to localKeys. Resolve only
      // initialized own keys here, under the complete no-write proof.
      const name = target.module.string(op === OP_FIELD_GET ? body.fixOperand(i, 1) : body.b(i));
      if (!c.initial.has(name)) return undefined;
      reads.set(i, name);
    }
  }
  let count = 0;
  for (const v of receivers) count += uses.get(v) ?? 0;
  if (!reads.size || count !== reads.size +
      remove.filter(i => body.op(i) === OP_CONVERT_CHECK).length) return undefined;
  return { remove, reads };
}

export function planDrilling(view: ProgramView, funcs: ReadonlyMap<string, MirInstance>, bases: ReadonlySet<string>,
    narrow: (inst: MirInstance) => ProvenNarrow) {
  const objects = new Map<MirInstance, Map<number, Candidate>>();
  const approved = new Map<Candidate, number>();
  const plans = new Map<MirInstance, (() => number)[]>();
  for (const [target, sites] of makers(view, funcs)) {
    if (suspended(target)) continue;
    const inputs = sites.map(({ parent, make }) => {
      let cs = objects.get(parent);
      if (!cs) {
        cs = candidates(view, parent, bases, () => narrow(parent), true);
        objects.set(parent, cs);
      }
      return parent.func.body.listOperands(make).map(v => cs.get(captureSource(view, parent.func.body, v)));
    });
    for (let k = 0; k < inputs[0]!.length; k++) {
      const slot = inputs.map(a => a[k]).filter((c): c is Candidate => !!c);
      if (slot.length !== inputs.length) continue;
      const first = slot[0]!;
      if (slot.some(c => c.cls !== first.cls)) continue;
      const p = projection(view, target, k, first);
      if (!p) continue;
      const names = [...new Set(p.reads.values())];
      if (slot.some(c => names.some(name => !c.initial.has(name)))) continue;
      for (const c of slot) approved.set(c, (approved.get(c) ?? 0) + 1);
      const actions = plans.get(target) ?? [];
      actions.push(() => {
        if (slot.some(c => approved.get(c) !== c.captures.length)) return 0;
        let base = 0;
        sites.forEach(({ parent, make }, index) => {
          const body = parent.func.body;
          const args = body.listOperands(make);
          base = args.length;
          const values = names.map(name => slot[index]!.initial.get(name)!);
          args[k] = values[0]!;
          args.push(...values.slice(1));
          body.setB(make, body.allocExtra([body.fixOperand(make, 0), args.length, ...args]));
        });
        const { body, env } = target.func;
        for (const [i, name] of p.reads) {
          const idx = names.indexOf(name);
          body.setOp(i, OP_ENV_GET, 0);
          body.setA(i, env);
          body.setB(i, idx === 0 ? k : base + idx - 1);
        }
        for (const i of p.remove) body.removeInst(i);
        return sites.length;
      });
      plans.set(target, actions);
    }
  }
  return (target: MirInstance): number => (plans.get(target) ?? []).reduce((n, apply) => n + apply(), 0);
}
