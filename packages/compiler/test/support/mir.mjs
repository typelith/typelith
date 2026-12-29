// Shared fixtures of the hand-built MIR unit tests. Construction order decides SSA numbers and definition indexes: after changing this, check the printed results.
import { FK_NORMAL, MirBody, MirModule } from "../../src/mir/ir/body.ts";
import { MirBuilder } from "../../src/mir/ir/build.ts";
import { MTY_BOOLEAN, MTY_NUMBER, MTY_UNDEFINED, OP_CONST_NUM, OP_NUM_BINOP, OP_NUM_CMP, VK_PARAM } from "../../src/mir/ir/ops.ts";

export const NO_TYPES = { getType: () => undefined };
export const BOP_ADD = 1;
export const BOP_MUL = 3;
export const BOP_LT = 15;

export function numConst(b, v) {
  const dv = new DataView(new ArrayBuffer(8));
  dv.setFloat64(0, v, true);
  return b.emit(OP_CONST_NUM, MTY_NUMBER, dv.getInt32(0, true), dv.getInt32(4, true));
}

/** A function body with only the entry block. */
export function entryBody() {
  const body = new MirBody();
  const b = new MirBuilder(body, MTY_UNDEFINED);
  const entry = b.newEntryBlock();
  return { body, b, entry };
}

/** `test:m.ts#f(number…) -> number`; the definition is registered only when `fn()` is called. */
export function lazyFunc(paramCount = 0, types = NO_TYPES) {
  const mod = new MirModule("test:m.ts", types);
  const { body, b } = entryBody();
  const params = [];
  for (let k = 0; k < paramCount; k++) params.push(body.newValue(VK_PARAM, MTY_NUMBER, k));
  const fn = () => ({ defIdx: mod.internDef("test:m.ts#f"), kind: FK_NORMAL, params, hasSelf: false, env: -1, localSlots: [], declType: 0, retType: MTY_NUMBER, body });
  return { mod, body, b, params, fn };
}

export function newFunc(paramCount = 0) {
  const t = lazyFunc(paramCount);
  return { ...t, fn: t.fn() };
}

/** `let x = p0; while (x < 10) x = x + step; return x;`; step defaults to the constant 1 in the loop body. */
export function addCounterLoop({ body, b, params }, step) {
  const X = 1;
  b.declareVar(X, MTY_NUMBER);
  b.writeVar(X, b.cur, params[0]);
  const header = b.newBlock();
  const loopBody = b.newBlock();
  const exit = b.newBlock();
  b.jump(header);
  b.cur = header;
  const c = b.emit(OP_NUM_CMP, MTY_BOOLEAN, b.readVar(X), numConst(b, 10), BOP_LT);
  b.br(c, loopBody, exit);
  b.sealBlock(loopBody);
  b.cur = loopBody;
  const by = step?.();
  b.writeVar(X, b.cur, b.emit(OP_NUM_BINOP, MTY_NUMBER, b.readVar(X), by ?? numConst(b, 1), BOP_ADD));
  b.jump(header);
  b.sealBlock(header);
  b.sealBlock(exit);
  b.cur = exit;
  b.ret(b.readVar(X));
  body.flattenAliases();
}

/** Treats a one-argument function as the only exported entry: the minimal ProgramView lowering to the machine layer needs. */
export function exportedView(types, moduleKey, defKey, type) {
  const decl = { defKey, moduleKey, kind: 1, flags: 0, type, entryExport: true };
  return {
    types,
    initOrder: [moduleKey], entryInitOrders: [[moduleKey]],
    canonical: (k) => k,
    decl: (k) => (k === defKey ? decl : undefined),
    allClasses: () => [],
    classInfo: () => undefined,
    langDefs: () => new Set(),
    langItem: () => undefined,
    globals: () => [],
    toGlobalType: (_m, t) => t,
    switchKey: () => undefined,
    stdGlobalClasses: () => new Map(),
  };
}
