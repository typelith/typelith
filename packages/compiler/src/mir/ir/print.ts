// Deterministic text printing of MIR (@typelith/compiler/mir), for the expected snapshots of per-pass unit tests.
// Operands are walked only through the opcode table; printing the same body twice gives identical bytes. There is no parser back from text.

import { MirBody, POS_A, type MirFunc, type MirModule } from "./body.ts";
import { intrinsicInfo } from "../lowering/intrinsics.ts";
import { joinF64 } from "../../hir/tree/ops.ts";
import {
  F_CHECKED, F_CHECK_AT_USE, F_CTOR_STORE, F_ENTRY_CHECK, F_TDZ_STATIC, F_NO_THROW, F_PRIVATE_NAME, F_PROVEN, F_RT_COUNTS, F_SAT53, F_TDZ_EARLY, MTY_NAMES, OP_CONST_BOOL, OP_CONST_NUM,
  OP_INTRINSIC, OP_NUM_BINOP, OP_STR_CMP, OP_NUM_CMP, OP_NUM_UNOP, OP_STRICT_EQ, REP_NAMES, REP_NONE,
  SLOT_DEF, SLOT_DEF_OPT, SLOT_IMM, SLOT_STR, SLOT_TYPE, SLOT_VAL, T_BR, T_JUMP, T_RETURN, T_SWITCH, T_THROW,
  T_UNREACHABLE, TERM_NAMES, opInfo, type SlotKind,
} from "./ops.ts";

const BOP_TEXT: readonly string[] = ["", "+", "-", "*", "/", "%", "**", "|", "^", "&", "<<", ">>", ">>>", "===", "!==", "<", "<=", ">", ">=", "in", "instanceof"];
const UOP_TEXT: readonly string[] = ["", "+", "-", "!", "~", "typeof", "void"];

export function typeName(t: number): string {
  if (t < 0) return MTY_NAMES[-t] ?? `mty${-t}`;
  return t === 0 ? "_" : `t${t}`;
}

function valueDecl(body: MirBody, v: number): string {
  const rep = body.valueRep(v);
  return `v${v}: ${typeName(body.valueType(v))}${rep === REP_NONE ? "" : ` ${REP_NAMES[rep] ?? rep}`}`;
}

function slotText(mod: MirModule, body: MirBody, kind: SlotKind, raw: number): string {
  switch (kind) {
    case SLOT_VAL: return `v${body.resolve(raw)}`;
    case SLOT_TYPE: return typeName(raw);
    case SLOT_DEF: return `@${JSON.stringify(mod.def(raw))}`;
    case SLOT_DEF_OPT: return raw < 0 ? "_" : `@${JSON.stringify(mod.def(raw))}`;
    case SLOT_STR: return JSON.stringify(mod.string(raw));
    case SLOT_IMM: return String(raw);
    default: return `?${raw}`;
  }
}

function flagText(flags: number): string {
  let s = "";
  if ((flags & F_CHECKED) !== 0) s += " !checked";
  if ((flags & F_PROVEN) !== 0) s += " !proven";
  if ((flags & F_RT_COUNTS) !== 0) s += " !rtcounts";
  if ((flags & F_NO_THROW) !== 0) s += " !nothrow";
  if ((flags & F_SAT53) !== 0) s += " !sat53";
  if ((flags & F_TDZ_EARLY) !== 0) s += " !early";
  if ((flags & F_CHECK_AT_USE) !== 0) s += " !atuse";
  if ((flags & F_PRIVATE_NAME) !== 0) s += " !private";
  if ((flags & F_TDZ_STATIC) !== 0) s += " !static";
  if ((flags & F_CTOR_STORE) !== 0) s += " !ctorstore";
  if ((flags & F_ENTRY_CHECK) !== 0) s += " !entry";
  return s;
}

export function printInst(mod: MirModule, body: MirBody, i: number): string {
  const code = body.op(i);
  const info = opInfo(code);
  let head = info.name;
  const sub = body.subop(i);
  if (code === OP_NUM_BINOP || code === OP_NUM_CMP || code === OP_STRICT_EQ || code === OP_STR_CMP) head += ` ${BOP_TEXT[sub] ?? sub}`;
  else if (code === OP_NUM_UNOP) head += ` ${UOP_TEXT[sub] ?? sub}`;
  const parts: string[] = [];
  if (code === OP_CONST_NUM) parts.push(String(joinF64(body.a(i), body.b(i))));
  else if (code === OP_CONST_BOOL) parts.push(body.a(i) !== 0 ? "true" : "false");
  else {
    body.forEachSlot(i, (kind, pos) => {
      if (pos === POS_A && code === OP_INTRINSIC) parts.push(intrinsicInfo(body.a(i))?.name ?? String(body.a(i)));
      else parts.push(slotText(mod, body, kind, body.readSlot(i, pos)));
    });
  }
  const rhs = `${head}${parts.length > 0 ? ` ${parts.join(", ")}` : ""}${flagText(body.flags(i))}`;
  const r = body.result(i);
  return r >= 0 ? `${valueDecl(body, r)} = ${rhs}` : rhs;
}

function edgeText(body: MirBody, target: number, args: readonly number[]): string {
  return args.length === 0 ? `b${target}` : `b${target}(${args.map((a) => `v${body.resolve(a)}`).join(", ")})`;
}

function termText(body: MirBody, b: number): string {
  const op = body.termOp(b);
  const tv = body.termVal(b);
  const edges = body.edges(b);
  switch (op) {
    case T_JUMP: return `jump ${edgeText(body, edges[0]!.target, edges[0]!.args)}`;
    case T_BR: return `br v${body.resolve(tv)}, ${edgeText(body, edges[0]!.target, edges[0]!.args)}, ${edgeText(body, edges[1]!.target, edges[1]!.args)}`;
    case T_SWITCH: {
      const cases = body.switchCases(b);
      const arms = cases.map((c, k) => `${c}: ${edgeText(body, edges[k + 1]!.target, edges[k + 1]!.args)}`);
      return `switch v${body.resolve(tv)} [default ${edgeText(body, edges[0]!.target, edges[0]!.args)}${arms.length > 0 ? `, ${arms.join(", ")}` : ""}]`;
    }
    case T_RETURN: return tv >= 0 ? `return v${body.resolve(tv)}` : "return";
    case T_THROW: return `throw v${body.resolve(tv)}`;
    case T_UNREACHABLE: return "unreachable";
    default: return TERM_NAMES[op] ?? `term${op}`;
  }
}

export function printBody(mod: MirModule, body: MirBody, indent = ""): string {
  const lines: string[] = [];
  for (const b of body.blockOrder()) {
    const params = body.blockParams(b);
    const unwind = body.unwindBlock(b);
    lines.push(`${indent}b${b}${params.length > 0 ? `(${params.map((p) => valueDecl(body, p)).join(", ")})` : ""}:${unwind >= 0 ? ` unwind b${unwind}` : ""}`);
    for (const i of body.instsOf(b)) lines.push(`${indent}  ${printInst(mod, body, i)}`);
    lines.push(`${indent}  ${termText(body, b)}`);
  }
  return lines.join("\n");
}

export function printFunc(mod: MirModule, fn: MirFunc): string {
  const params = fn.params.map((p) => valueDecl(fn.body, p)).join(", ");
  const kind = ["", "fn", "init", "method", "ctor"][fn.kind] ?? "fn";
  const env = fn.env >= 0 ? `env v${fn.env}; ` : "";
  const slots = fn.localSlots.length > 0 ? ` slots [${fn.localSlots.map(typeName).join(", ")}]` : "";
  return `${kind} @${JSON.stringify(mod.def(fn.defIdx))}(${env}${params}) -> ${typeName(fn.retType)}${slots} {\n${printBody(mod, fn.body)}\n}`;
}

export function printModule(mod: MirModule, funcs: readonly MirFunc[] = mod.funcs): string {
  return `module ${JSON.stringify(mod.moduleKey)}\n${funcs.map((f) => printFunc(mod, f)).join("\n")}\n`;
}
