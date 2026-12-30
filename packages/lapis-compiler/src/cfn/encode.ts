// Encoding of compositor functions: DAG to ir array.
//
// - Only nodes reachable from the outputs are emitted (statements checked by if but not affecting the result stay out), in node number (topological) order; each operation gets a new register
//   (written once, SSA); inputs are r0 .. r(nIn − 1).
// - The constant pool is ordered by first use in instructions, one entry per bit pattern (−0 differs from 0); Interp tables are contiguous in the pool [n, flags, xs…, ys…].
// - Limits: instructions ≤ 256, registers ≤ 128, constants ≤ 128, parameters ≤ 16, outputs ≤ 8. Over a limit reports `compositor function is too large: …`.
//   The Rust loader validates again; this only produces legal programs (vm_tests of crates/lapis checks against the frozen corpus vm-vectors.json; test/lith-macro.test.mjs checks the macro rules).
import { ProgramBuilder, TooLarge } from '@lapisui/core/compiler-contracts';
import { TRANSCENDENTAL } from './ops.js';
import type { GraphNode } from './graph.js';
export { TooLarge };

/** Result of encoding: the ir array and its statistics (transcendental: the program uses transcendental functions). */
export interface Program {
  ir: number[];
  nCode: number;
  nRegs: number;
  nConst: number;
  transcendental: boolean;
}

/**
 * outputs: one node per output; nIn: number of parameters. Returns { ir, nCode, nRegs, nConst, transcendental } (transcendental: uses transcendental functions).
 */
export function encode(outputs: GraphNode[], nIn: number): Program {
  const builder = new ProgramBuilder(nIn);
  const live = new Set<GraphNode>();
  const mark = (n: GraphNode): void => {
    if (live.has(n)) return;
    live.add(n);
    for (const a of n.args) mark(a);
  };
  for (const n of outputs) mark(n);
  const order = [...live].filter((n) => typeof n.op === "number").sort((a, b) => a.id - b.id);

  const regs = new Map<GraphNode, number>();
  const operand = (n: GraphNode): number => {
    if (n.op === "in") return n.index;
    const cached = regs.get(n);
    if (cached !== undefined) return cached;
    if (typeof n.op === 'number') throw new Error('compositor graph is out of order');
    const t = n.table;
    const ref = t ? builder.table(t.xs, t.ys, t.flags) : builder.k(n.v);
    regs.set(n, ref);
    return ref;
  };
  let transcendental = false;
  for (const n of order) {
    const op = n.op as number;
    const [a, b, c] = n.args.map(operand);
    regs.set(n, builder.op(op, a ?? 0, b, c));
    if (TRANSCENDENTAL.has(op)) transcendental = true;
  }
  outputs.forEach((n, k) => builder.out(k, operand(n)));
  return { ir: builder.ir(), nCode: builder.code.length / 2, nRegs: builder.next, nConst: builder.consts.length, transcendental };
}
