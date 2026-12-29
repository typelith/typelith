// @typelith/compiler/mir Streaming binary fingerprint of a MirFunc.
// Walks MirBody's blocks, instructions, terminators, edges, and values directly into a CanonHash64 word hasher (
// a non-cryptographic 64-bit digest, identical in Node and in `lith`), substituting snapshot-local type / string /
// definition ids with canonical keys — zero JSON serialization, ZERO per-word allocations, ZERO temporary nested arrays.
// watch.ts / hot-constants.ts only compare the digest of one definition's previous body with its next one (never digests of
// different definitions against each other), so a 64-bit digest is enough: a missed edit needs a 2^-64 coincidence per edit.

import { canonHash64ToHex } from "../../hir/shared/hash.ts";
import { CanonHasher } from "../../hir/types/int-tuples.ts";
import type { MirFunc } from "../ir/body.ts";
import { SLOT_DEF, SLOT_DEF_OPT, SLOT_STR, SLOT_TYPE, T_SWITCH } from "../ir/ops.ts";

export interface MirCanonicalKeys {
  type(id: number): string;
  str(id: number): string;
  def(idx: number): string;
}

class WordHasher {
  private readonly h = new CanonHasher();

  word(v: number): void {
    this.h.word(v | 0);
  }

  /** A tag word, then the text as its UTF-16 length and code units (CanonHasher.text). */
  tag(t: number, text: string): void {
    this.h.word(t);
    this.h.text(text);
  }

  hex(): string {
    return canonHash64ToHex(this.h.finish(0));
  }
}

export function mirFuncDigest(fn: MirFunc, keys: MirCanonicalKeys): string {
  const h = new WordHasher();
  const typeKey = (id: number): void => {
    if (id <= 0) {
      h.word(-3);
      h.word(id);
    } else {
      h.tag(-4, keys.type(id));
    }
  };

  h.word(fn.kind);
  h.word(fn.hasSelf ? 1 : 0);
  h.word(fn.usesThis ? 1 : 0);
  h.word(fn.coroStep ? 1 : 0);
  h.word(fn.env);
  h.word(fn.params.length);
  for (let i = 0; i < fn.params.length; i++) h.word(fn.params[i]!);
  h.word(fn.localSlots.length);
  for (let i = 0; i < fn.localSlots.length; i++) typeKey(fn.localSlots[i]!);
  typeKey(fn.retType);

  const body = fn.body;
  const order = body.blockOrder();
  h.word(order.length);
  for (let bi = 0; bi < order.length; bi++) {
    const b = order[bi]!;
    h.word(b);
    const params = body.blockParams(b);
    h.word(params.length);
    for (let k = 0; k < params.length; k++) h.word(params[k]!);

    for (let i = body.firstInst(b); i >= 0; i = body.nextInst(i)) {
      h.word(body.word0(i));
      h.word(body.result(i));
      body.forEachSlot(i, (kind, pos) => {
        const raw = body.readSlot(i, pos);
        if (kind === SLOT_TYPE) typeKey(raw);
        else if (kind === SLOT_STR) h.tag(-5, keys.str(raw));
        else if (kind === SLOT_DEF || (kind === SLOT_DEF_OPT && raw >= 0)) h.tag(-6, keys.def(raw));
        else h.word(raw);
      });
    }

    const op = body.termOp(b);
    h.word(-2);
    h.word(op);
    h.word(body.termVal(b));
    h.word(body.unwindBlock(b));
    const edges = body.edges(b);
    h.word(edges.length);
    for (let k = 0; k < edges.length; k++) {
      const e = edges[k]!;
      h.word(e.target);
      h.word(e.args.length);
      for (let j = 0; j < e.args.length; j++) h.word(e.args[j]!);
    }
    if (op === T_SWITCH) {
      const cases = body.switchCases(b);
      h.word(cases.length);
      for (let k = 0; k < cases.length; k++) h.word(cases[k]!);
    }
  }

  h.word(-1);
  const values = body.valueCount;
  h.word(values);
  for (let v = 0; v < values; v++) {
    h.word(body.valueKind(v) | (body.valueRep(v) << 8) | (body.valueFlags(v) << 16));
    typeKey(body.valueType(v));
    h.word(body.valueDef(v));
    h.word(body.valueAux(v));
  }
  return h.hex();
}
