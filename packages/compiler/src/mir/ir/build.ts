// The builder: blocks, instructions, terminators, and SSA with block parameters after Braun et al. 2013.
// Variables are integer keys of the caller (m1 uses BindingId). A block that is not sealed gets incomplete
// parameters, and sealing adds an argument for each predecessor. A trivial parameter (all arguments are the same value or the parameter
// itself) becomes a VK_ALIAS, and its arguments are removed from all incoming edges. The users of a removed one are not checked again: the
// parameters that stay are not minimal, but correct.

import { MirBody, type Edge } from "./body.ts";
import {
  OP_CONST_UNDEF, T_BR, T_JUMP, T_RETURN, T_THROW, T_UNREACHABLE, VK_BLOCK_PARAM, VK_INST, packWord0,
} from "./ops.ts";

export class MirBuilder {
  readonly body: MirBody;
  /** Where instructions go; -1 means dead code (the last statement has ended the block). */
  cur = -1;
  private readonly preds = new Map<number, number[]>();
  private readonly sealed = new Set<number>();
  private readonly currentDef = new Map<number, Map<number, number>>();
  private readonly incomplete = new Map<number, Map<number, number>>();
  private readonly varTypes = new Map<number, number>();
  private undefValue = -1;
  /** The current source position (written to instSites). */
  site = -1;
  /** Type of an undefined value (the result of const.undef). */
  private readonly undefType: number;

  constructor(body: MirBody, undefType: number) {
    this.body = body;
    this.undefType = undefType;
  }

  newBlock(unwind = -1): number {
    const b = this.body.newBlockIn(unwind);
    this.preds.set(b, []);
    return b;
  }

  /** The entry block: has no predecessors, so it is sealed at once. */
  newEntryBlock(): number {
    const b = this.newBlock();
    this.sealed.add(b);
    this.cur = b;
    return b;
  }

  get isDead(): boolean { return this.cur < 0; }

  predsOf(b: number): readonly number[] { return this.preds.get(b) ?? []; }

  isSealed(b: number): boolean { return this.sealed.has(b); }

  // ---- Instructions ----

  emit(code: number, type: number, a: number, b: number, subop = 0, flags = 0): number {
    if (this.cur < 0) throw new Error("MirBuilder.emit in dead code");
    return this.body.emitValue(this.cur, packWord0(code, subop, flags), type, a, b, this.site);
  }

  // ---- Terminators ----

  private addPred(target: number, from: number): void {
    const list = this.preds.get(target);
    if (list === undefined) throw new Error(`unknown block b${target}`);
    if (this.sealed.has(target)) throw new Error(`edge into sealed block b${target}`);
    list.push(from);
  }

  /** An edge with explicit arguments, for the explicit parameters the target has already; those for Braun parameters are added after them. */
  jump(target: number, args: readonly number[] = []): void {
    const from = this.cur;
    if (from < 0) return;
    this.addPred(target, from);
    this.body.setTerm(from, T_JUMP, -1, this.body.encodeEdge({ target, args: this.withBraunArgs(target, args) }), -1);
    this.cur = -1;
  }

  br(cond: number, t: number, f: number, targs: readonly number[] = [], fargs: readonly number[] = []): void {
    const from = this.cur;
    if (from < 0) return;
    this.addPred(t, from);
    this.addPred(f, from);
    const te = this.body.encodeEdge({ target: t, args: this.withBraunArgs(t, targs) });
    const fe = this.body.encodeEdge({ target: f, args: this.withBraunArgs(f, fargs) });
    this.body.setTerm(from, T_BR, cond, te, fe);
    this.cur = -1;
  }

  /**
   * A SWITCH on `disc` (a value of REP_I32). The targets must not have explicit parameters, and each may occur once (Braun arguments are per predecessor).
   */
  switchTo(disc: number, defaultTarget: number, cases: readonly { readonly value: number; readonly target: number }[]): void {
    const from = this.cur;
    if (from < 0) return;
    const targets = [defaultTarget, ...cases.map((c) => c.target)];
    if (new Set(targets).size !== targets.length) throw new Error(`switch in b${from}: duplicate targets`);
    for (const t of targets) this.addPred(t, from);
    this.body.setSwitch(from, disc,
      { target: defaultTarget, args: this.withBraunArgs(defaultTarget, []) },
      cases.map((c) => ({ value: c.value, edge: { target: c.target, args: this.withBraunArgs(c.target, []) } })));
    this.cur = -1;
  }

  /**
   * The virtual predecessor of a handler block (the target of unwindBlock): exception edges carry no Braun arguments, and the block's only
   * parameter is the exception. Reading a variable there gives its definition before the try statement; one that is
   * written in the try and live at the handler was moved to a local slot by findEhSharedLocals. Seals the handler.
   */
  sealHandler(handler: number, preTry: number): void {
    const list = this.preds.get(handler);
    if (list === undefined || list.length !== 0) throw new Error(`handler b${handler} already has predecessors`);
    list.push(preTry);
    this.sealed.add(handler);
  }

  /** SSA reads continue from the suspension site, even though execution resumes via entry. */
  resumeAfterReturn(resume: number): void {
    this.addPred(resume, this.cur);
    this.ret(-1);
    this.sealBlock(resume);
    this.cur = resume;
  }

  ret(v: number): void {
    if (this.cur < 0) return;
    this.body.setTerm(this.cur, T_RETURN, v, -1, -1);
    this.cur = -1;
  }

  throwValue(v: number): void {
    if (this.cur < 0) return;
    if (this.site >= 0) this.body.setTermSite(this.cur, this.site);
    this.body.setTerm(this.cur, T_THROW, v, -1, -1);
    this.cur = -1;
  }

  unreachable(): void {
    if (this.cur < 0) return;
    this.body.setTerm(this.cur, T_UNREACHABLE, -1, -1, -1);
    this.cur = -1;
  }

  /**
   * An edge can never enter a block with complete Braun parameters: only sealed blocks have them, and they get no more edges. For a block that
   * is not sealed, sealing adds the arguments. So only the number of explicit arguments is checked here.
   */
  private withBraunArgs(target: number, explicit: readonly number[]): number[] {
    const params = this.body.blockParams(target);
    const pending = this.incomplete.get(target)?.size ?? 0;
    if (explicit.length !== params.length - pending) {
      throw new Error(`edge to b${target}: ${explicit.length} args for ${params.length - pending} explicit params`);
    }
    return [...explicit];
  }

  /** An explicit block parameter, such as the result at a join. Has to be made before any incoming edge and any Braun parameter. */
  addExplicitParam(block: number, type: number): number {
    if ((this.preds.get(block)?.length ?? 0) !== 0) throw new Error(`explicit param on b${block} after edges`);
    const v = this.body.newValue(VK_BLOCK_PARAM, type, block);
    this.body.setBlockParams(block, [...this.body.blockParams(block), v]);
    return v;
  }

  // ---- Braun SSA ----

  declareVar(variable: number, type: number): void {
    this.varTypes.set(variable, type);
  }

  writeVar(variable: number, block: number, v: number): void {
    let defs = this.currentDef.get(block);
    if (defs === undefined) {
      defs = new Map();
      this.currentDef.set(block, defs);
    }
    defs.set(variable, v);
  }

  readVar(variable: number, block: number = this.cur): number {
    const hit = this.currentDef.get(block)?.get(variable);
    if (hit !== undefined) return this.body.resolve(hit);
    return this.readVarRecursive(variable, block);
  }

  private readVarRecursive(variable: number, block: number): number {
    let v: number;
    const preds = this.preds.get(block) ?? [];
    if (!this.sealed.has(block)) {
      v = this.newParam(block, variable);
      let inc = this.incomplete.get(block);
      if (inc === undefined) {
        inc = new Map();
        this.incomplete.set(block, inc);
      }
      inc.set(variable, v);
    } else if (preds.length === 0) {
      v = this.undef();
    } else if (preds.length === 1) {
      v = this.readVar(variable, preds[0]!);
    } else {
      v = this.newParam(block, variable);
      this.writeVar(variable, block, v);
      v = this.addParamOperands(variable, block, v);
    }
    this.writeVar(variable, block, v);
    return v;
  }

  private newParam(block: number, variable: number): number {
    const type = this.varTypes.get(variable);
    if (type === undefined) throw new Error(`read of undeclared variable ${variable}`);
    const v = this.body.newValue(VK_BLOCK_PARAM, type, block, variable);
    // A negative variable is the compiler's own (a constructor's receiver, a switch binding): no source binding to name.
    if (this.body.debugSSA && variable >= 0) this.body.bindDebug(v, variable);
    this.body.setBlockParams(block, [...this.body.blockParams(block), v]);
    return v;
  }

  private addParamOperands(variable: number, block: number, param: number): number {
    for (const p of new Set(this.preds.get(block) ?? [])) {
      const arg = this.readVar(variable, p);
      this.appendEdgeArg(p, block, arg);
    }
    return this.tryRemoveTrivial(block, param);
  }

  private appendEdgeArg(from: number, to: number, arg: number): void {
    const edges = this.body.edges(from);
    const next: Edge[] = edges.map((e) => (e.target === to ? { target: e.target, args: [...e.args, arg] } : e));
    this.body.setEdges(from, next);
  }

  private tryRemoveTrivial(block: number, param: number): number {
    let same = -1;
    const params = this.body.blockParams(block);
    const idx = params.indexOf(param);
    if (idx < 0) return param;
    for (const p of this.preds.get(block) ?? []) {
      for (const e of this.body.edges(p)) {
        if (e.target !== block) continue;
        const op = this.body.resolve(e.args[idx]!);
        if (op === same || op === param) continue;
        if (same !== -1) return param; // at least two different arguments: not trivial
        same = op;
      }
    }
    if (same === -1) same = this.undef();
    // Remove the parameter and its argument on every incoming edge; the parameter becomes an alias
    this.body.setBlockParams(block, params.filter((_, i) => i !== idx));
    for (const p of new Set(this.preds.get(block) ?? [])) {
      const edges = this.body.edges(p);
      this.body.setEdges(p, edges.map((e) => (e.target === block ? { target: e.target, args: e.args.filter((_, i) => i !== idx) } : e)));
    }
    this.body.makeAlias(param, same);
    return same;
  }

  sealBlock(block: number): void {
    if (this.sealed.has(block)) return;
    const inc = this.incomplete.get(block);
    this.sealed.add(block);
    if (inc !== undefined) {
      this.incomplete.delete(block);
      for (const [variable, param] of inc) this.addParamOperands(variable, block, param);
    }
  }

  /** A const.undef at the start of the entry block, for a variable that is read before it is assigned. */
  private undef(): number {
    if (this.undefValue >= 0) return this.undefValue;
    const entry = this.body.entryBlock;
    const v = this.body.newValue(VK_INST, this.undefType, -1);
    this.body.insertInstBefore(entry, this.body.firstInst(entry), packWord0(OP_CONST_UNDEF), v, 0, 0);
    this.undefValue = v;
    return v;
  }
}
