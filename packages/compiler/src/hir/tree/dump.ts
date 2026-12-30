// Deterministic, readable S-expressions of TIR and HIR, for test snapshots and `--emit tir,hir`.

import { NO_BIND, NO_DEF, NO_EXPANSION, NO_NODE, NO_STR, NO_TYPE, asBindingId, asDefRef, asNodeId, asStrId, type BindingId, type DefRef, type LocalTypeId, type NodeId } from "../ids.ts";
import { joinF64, readLitBigInt } from "./ops.ts";
import {
  AssignOp, BOp, UOp, LOp, VarDeclKind, ConvKind,
  HK_BINARY,
  HK_BREAK,
  HK_CAPTURE_GET,
  HK_CONTINUE,
  FLAG_CONVERT_ASSERTED,
  HK_CONVERT,
  HK_GLOBAL_GET,
  HK_GLOBAL_SET,
  HK_INSTANCEOF,
  HK_LET,
  HK_LIT_BIGINT,
  HK_LIT_BOOL,
  HK_LIT_NUM,
  HK_LIT_STR,
  HK_LOCAL_GET,
  HK_LOCAL_SET,
  HK_LOGICAL,
  HK_PROP_SET,
  HK_UNARY,
  NK_NONE,
  SH_BINARY,
  SH_BITS64,
  SH_CALL,
  SH_CALL_RECV,
  SH_HEAD_SLICE,
  SH_NODE_STR,
  SH_NONE,
  SH_SCALAR1,
  SH_SLICE,
  SH_STRUCT,
  SH_UNARY,
  TK_ASSIGN,
  TK_ASSIGN_LOGICAL,
  TK_IDENT,
  TK_NO_SUB_TEMPLATE,
  TK_REGEX,
  TK_VAR_STMT,
  schemaOf,
  type NodeOf,
} from "../schema.ts";
import { defRefIndex, isImportDefRef, type ReadableSeg } from "./segment.ts";

export interface DumpOptions {
  readonly showIds?: boolean;
  readonly showPos?: boolean;
  readonly showOrigin?: boolean;
}

function escapeStr(s: string): string {
  let out = '"';
  for (let i = 0; i < s.length; i++) {
    const ch = s.charCodeAt(i);
    if (ch === 0x22) out += '\\"';
    else if (ch === 0x5c) out += "\\\\";
    else if (ch === 0x0a) out += "\\n";
    else if (ch === 0x0d) out += "\\r";
    else if (ch === 0x09) out += "\\t";
    else if (ch < 0x20) out += `\\x${ch.toString(16).padStart(2, "0")}`;
    else out += s[i]!;
  }
  out += '"';
  return out;
}

function formatF64(lo: number, hi: number): string {
  const v = joinF64(lo, hi);
  if (Object.is(v, -0)) return "-0";
  if (Number.isNaN(v)) return "NaN";
  if (v === Infinity) return "Infinity";
  if (v === -Infinity) return "-Infinity";
  return String(v);
}

function uopName(op: number): string {
  switch (op) {
    case UOp.POS: return "+";
    case UOp.NEG: return "-";
    case UOp.NOT: return "!";
    case UOp.BIT_NOT: return "~";
    case UOp.TYPEOF: return "typeof";
    case UOp.VOID: return "void";
    case UOp.IS_NULLISH: return "isNullish";
    default: return `uop#${op}`;
  }
}

function bopName(op: number): string {
  switch (op) {
    case BOp.ADD: return "+";
    case BOp.SUB: return "-";
    case BOp.MUL: return "*";
    case BOp.DIV: return "/";
    case BOp.MOD: return "%";
    case BOp.EXP: return "**";
    case BOp.BIT_OR: return "|";
    case BOp.BIT_XOR: return "^";
    case BOp.BIT_AND: return "&";
    case BOp.SHL: return "<<";
    case BOp.SHR: return ">>";
    case BOp.USHR: return ">>>";
    case BOp.EQ: return "===";
    case BOp.NE: return "!==";
    case BOp.LT: return "<";
    case BOp.LE: return "<=";
    case BOp.GT: return ">";
    case BOp.GE: return ">=";
    case BOp.IN: return "in";
    case BOp.INSTANCEOF: return "instanceof";
    default: return `bop#${op}`;
  }
}

function lopName(op: number): string {
  switch (op) {
    case LOp.AND: return "&&";
    case LOp.OR: return "||";
    case LOp.NULLISH: return "??";
    default: return `lop#${op}`;
  }
}

function aopName(op: number): string {
  switch (op) {
    case AssignOp.ASSIGN: return "=";
    case AssignOp.ADD: return "+=";
    case AssignOp.SUB: return "-=";
    case AssignOp.MUL: return "*=";
    case AssignOp.DIV: return "/=";
    case AssignOp.MOD: return "%=";
    case AssignOp.EXP: return "**=";
    case AssignOp.BIT_OR: return "|=";
    case AssignOp.BIT_XOR: return "^=";
    case AssignOp.BIT_AND: return "&=";
    case AssignOp.SHL: return "<<=";
    case AssignOp.SHR: return ">>=";
    case AssignOp.USHR: return ">>>=";
    default: return `aop#${op}`;
  }
}

function convName(c: number): string {
  switch (c) {
    case ConvKind.WIDEN: return "WIDEN";
    case ConvKind.CHECK: return "CHECK";
    case ConvKind.COERCE: return "COERCE";
    case ConvKind.COERCE_DEFAULT: return "COERCE_DEFAULT";
    default: return `CONV#${c}`;
  }
}

function varKindName(v: number): string {
  switch (v) {
    case VarDeclKind.LET: return "let";
    case VarDeclKind.CONST: return "const";
    case VarDeclKind.USING: return "using";
    case VarDeclKind.AWAIT_USING: return "await_using";
    default: return `var#${v}`;
  }
}

function formatBindRef(seg: ReadableSeg, id: BindingId): string {
  if (id === NO_BIND) return "b0";
  const idx = id as number;
  if (idx > 0 && idx <= seg.bindCount) {
    return `b${idx}(${escapeStr(seg.getBind(id).name)})`;
  }
  return `b${idx}`;
}

function formatDefRef(seg: ReadableSeg, ref: DefRef): string {
  if (ref === NO_DEF) return "def0";
  const idx = defRefIndex(ref);
  if (isImportDefRef(ref)) {
    if (idx >= 0 && idx < seg.importCount) {
      return `imp#${idx}(${escapeStr(seg.getImport(idx).defKey)})`;
    }
    return `imp#${idx}`;
  }
  if (idx >= 0 && idx < seg.declCount) {
    return `decl#${idx}(${escapeStr(seg.getDecl(idx).declPath)})`;
  }
  return `decl#${idx}`;
}

function formatTypeArgs(extra: Int32Array, start: number, count: number): string {
  if (count <= 0) return "";
  const items: string[] = [];
  for (let i = 0; i < count; i++) {
    items.push(`t${extra[start + i]!}`);
  }
  return ` targs=[${items.join(" ")}]`;
}

function dumpNode(seg: ReadableSeg, id: NodeId, indent: string, opts: DumpOptions): string {
  if (id === NO_NODE) return "_";
  const kind = seg.kindOf(id);
  if (kind === NK_NONE) return `(NK_NONE #${id})`;
  const entry = schemaOf(kind);
  const flags = seg.flagsOf(id);
  const typeId: LocalTypeId = seg.typeOf(id);
  const a = seg.slotA(id);
  const b = seg.slotB(id);
  const extra = seg.extra;

  let head = `(${entry.name}`;
  if (opts.showIds === true) head += ` #${id}`;
  if (typeId !== NO_TYPE) head += ` :t${typeId}`;
  if (opts.showPos === true) head += ` @${seg.posOf(id)}`;
  if (opts.showOrigin === true) {
    const orig = seg.originOf(id);
    if (orig !== NO_NODE) head += ` orig=#${orig}`;
  }
  const exp = seg.expansionOf(id);
  if (exp !== NO_EXPANSION) head += ` exp=${exp}`;

  // Flags and operators
  if (kind === HK_BINARY) {
    head += ` op=${bopName(flags)}`;
  } else if (kind === HK_LOGICAL || kind === TK_ASSIGN_LOGICAL) {
    head += ` op=${lopName(flags)}`;
  } else if (kind === TK_ASSIGN) {
    head += ` op=${aopName(flags)}`;
  } else if (kind === TK_VAR_STMT || kind === HK_LET) {
    head += ` var=${varKindName(flags & 0x7)}`;
    if ((flags >>> 3) !== 0) head += ` flags=${flags}`;
  } else if (flags !== 0) {
    head += ` flags=${flags}`;
  }

  const nextIndent = `${indent}  `;

  switch (entry.shape) {
    case SH_NONE:
      return `${head})`;

    case SH_BITS64: {
      if (kind === HK_LIT_NUM) {
        return `${head} ${formatF64(a, b)})`;
      }
      if (kind === HK_LIT_BIGINT) {
        return `${head} ${readLitBigInt(seg, id as NodeOf<typeof HK_LIT_BIGINT>).toString(10)}n)`;
      }
      return `${head} lo=${a} hi=${b})`;
    }

    case SH_SCALAR1: {
      if (kind === HK_LIT_STR) {
        return `${head} ${escapeStr(seg.strings.get(asStrId(a)))})`;
      }
      if (kind === HK_LIT_BOOL) {
        return `${head} ${a !== 0 ? "true" : "false"})`;
      }
      if (kind === TK_NO_SUB_TEMPLATE) {
        return `${head} ${escapeStr(seg.strings.get(asStrId(a)))})`;
      }
      if (kind === TK_REGEX) {
        return `${head} pattern=${escapeStr(seg.strings.get(asStrId(a)))} reFlags=${escapeStr(seg.strings.get(asStrId(b)))})`;
      }
      if (kind === TK_IDENT || kind === HK_LOCAL_GET) {
        return `${head} ${formatBindRef(seg, asBindingId(a))})`;
      }
      if (kind === HK_GLOBAL_GET) {
        return `${head} ${formatDefRef(seg, asDefRef(a))})`;
      }
      if (kind === HK_CAPTURE_GET) {
        return `${head} slot=${a} ${formatBindRef(seg, asBindingId(b))})`;
      }
      if (kind === HK_BREAK || kind === HK_CONTINUE) {
        const lbl = asStrId(a);
        return lbl === NO_STR ? `${head})` : `${head} label=${escapeStr(seg.strings.get(lbl))})`;
      }
      return b === 0 ? `${head} a=${a})` : `${head} a=${a} b=${b})`;
    }

    case SH_UNARY: {
      if (kind === HK_UNARY) head += ` op=${uopName(b)}`;
      else if (kind === HK_CONVERT) head += ` conv=${convName(b)}${(seg.flagsOf(id) & FLAG_CONVERT_ASSERTED) !== 0 ? " asserted" : ""}`;
      else if (kind === HK_LET || kind === HK_LOCAL_SET) head += ` ${formatBindRef(seg, asBindingId(b))}`;
      else if (kind === HK_GLOBAL_SET || kind === HK_INSTANCEOF) head += ` ${formatDefRef(seg, asDefRef(b))}`;
      else if (b !== 0) head += ` b=${b}`;
      if (a === 0) return `${head} _)`;
      return `${head} ${dumpNode(seg, asNodeId(a), nextIndent, opts)})`;
    }

    case SH_NODE_STR: {
      const str = escapeStr(seg.strings.get(asStrId(b)));
      const childStr = a === 0 ? "_" : dumpNode(seg, asNodeId(a), nextIndent, opts);
      return `${head} ${str} ${childStr})`;
    }

    case SH_BINARY: {
      const leftStr = a === 0 ? "_" : dumpNode(seg, asNodeId(a), nextIndent, opts);
      const rightStr = b === 0 ? "_" : dumpNode(seg, asNodeId(b), nextIndent, opts);
      return `${head} ${leftStr} ${rightStr})`;
    }

    case SH_SLICE: case SH_HEAD_SLICE: {
      const headed = entry.shape === SH_HEAD_SLICE;
      if (headed) {
        head += entry.aIsNode
          ? ` ${a === 0 ? "_" : dumpNode(seg, asNodeId(a), nextIndent, opts)}`
          : ` ${formatDefRef(seg, asDefRef(a))}`;
      }
      const start = headed ? b + entry.headerWords : a;
      const len = headed ? extra[b]! : b;
      const parts: string[] = [];
      for (let i = 0; i < len; i++) {
        parts.push(`\n${nextIndent}${dumpNode(seg, asNodeId(extra[start + i]!), nextIndent, opts)}`);
      }
      return `${head}${parts.join("")})`;
    }

    case SH_CALL: case SH_CALL_RECV: {
      const start = b + entry.headerWords;
      const argc = extra[start - 2]!;
      if (entry.shape === SH_CALL_RECV) head += ` member=${extra[b]!}`;
      head += formatTypeArgs(extra, start + argc, extra[start - 1]!);
      const parts = [entry.aIsNode ? dumpNode(seg, asNodeId(a), nextIndent, opts) : `target=${a}`];
      for (let i = 0; i < argc; i++) parts.push(dumpNode(seg, asNodeId(extra[start + i]!), nextIndent, opts));
      return `${head} ${parts.join(" ")})`;
    }

    case SH_STRUCT: {
      const items: string[] = [];
      if (entry.aIsNode) {
        items.push(a === 0 ? "_" : dumpNode(seg, asNodeId(a), nextIndent, opts));
      } else if (kind === HK_PROP_SET) {
        head += ` prop=${escapeStr(seg.strings.get(asStrId(a)))}`;
      } else if (a !== 0) {
        head += ` head=${a}`;
      }
      const len = entry.structLen;
      const mask = entry.structNodeMask;
      for (let i = 0; i < len; i++) {
        const raw = extra[b + i]!;
        if ((mask & (1 << i)) !== 0) {
          items.push(raw === 0 ? "_" : dumpNode(seg, asNodeId(raw), nextIndent, opts));
        } else {
          items.push(String(raw));
        }
      }
      return items.length === 0 ? `${head})` : `${head} ${items.join(" ")})`;
    }
  }
}

export function dumpTreeSeg(seg: ReadableSeg, opts: DumpOptions = {}): string {
  const lines: string[] = [];
  const macroTag = seg.hasMacroCalls ? " macros=true" : "";
  lines.push(`(segment ${escapeStr(seg.moduleKey)} stage=${seg.stage}${macroTag}`);

  if (seg.importCount > 0) {
    lines.push("  (imports");
    for (let i = 0; i < seg.importCount; i++) {
      const imp = seg.getImport(i);
      const ty = imp.localTypeId === NO_TYPE ? "" : ` :t${imp.localTypeId}`;
      lines.push(`    (import #${i} ${escapeStr(imp.defKey)} kind=${imp.kind}${ty})`);
    }
    lines.push("  )");
  }

  if (seg.exportCount > 0) {
    lines.push("  (exports");
    for (let i = 0; i < seg.exportCount; i++) {
      const exp = seg.getExport(i);
      const reMod = exp.reexportModule === undefined ? "" : ` from=${escapeStr(exp.reexportModule)}`;
      lines.push(`    (export ${escapeStr(exp.exportName)} target=${formatDefRef(seg, exp.targetDef)}${reMod} flags=${exp.flags})`);
    }
    lines.push("  )");
  }

  if (seg.bindCount > 0) {
    lines.push("  (binds");
    for (let i = 1; i <= seg.bindCount; i++) {
      const id = asBindingId(i);
      const b = seg.getBind(id);
      const ty = b.typeId === NO_TYPE ? "" : ` :t${b.typeId}`;
      lines.push(`    (bind b${i} ${escapeStr(b.name)}${ty} kf=${b.kindAndFlags})`);
    }
    lines.push("  )");
  }

  if (seg.declCount > 0) {
    lines.push("  (decls");
    for (let i = 0; i < seg.declCount; i++) {
      const d = seg.getDecl(i);
      const ty = d.typeId === NO_TYPE ? "" : ` :t${d.typeId}`;
      if (d.bodyNode === NO_NODE) {
        lines.push(`    (decl #${i} ${escapeStr(d.declPath)} kind=${d.kind}${ty} flags=${d.flags})`);
      } else {
        lines.push(`    (decl #${i} ${escapeStr(d.declPath)} kind=${d.kind}${ty} flags=${d.flags}`);
        if (d.parameterInit !== NO_NODE) lines.push(`      (parameter-init ${dumpNode(seg, d.parameterInit, "      ", opts)})`);
        lines.push(`      ${dumpNode(seg, d.bodyNode, "      ", opts)})`);
      }
    }
    lines.push("  )");
  }

  const roots = seg.roots;
  lines.push("  (roots");
  for (let i = 0; i < roots.length; i++) {
    const r = asNodeId(roots[i]!);
    lines.push(`    ${dumpNode(seg, r, "    ", opts)}`);
  }
  lines.push("  )");
  lines.push(")");
  return lines.join("\n");
}
