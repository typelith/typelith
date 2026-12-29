// Intermediate form of compositor functions: a hash-consed DAG. Nodes are numbered in creation order and arguments are always created before users,
// so emitting by number is a topological order (encode.ts). IEEE-exact operations on constant operands fold here (fold in ops.ts); transcendental functions do not fold.
import { OP, fold } from "./ops.js";

const scratch = new DataView(new ArrayBuffer(8));
/** Bit pattern of a number (distinguishes −0; NaN is unified) */
export function bitsKey(v: number): string {
  if (v !== v) return "nan";
  scratch.setFloat64(0, v);
  const hi = scratch.getUint32(0);
  const lo = scratch.getUint32(4);
  // like the hex of the 64-bit integer (no leading zeros)
  return hi === 0 ? lo.toString(16) : hi.toString(16) + lo.toString(16).padStart(8, "0");
}

/** JS truthiness (0, −0 and NaN are false) */
export const truthy = (x: number): boolean => !(x === 0 || x !== x);

/** Interp table: xs, ys and flags (bit 0 clamps the left end, bit 1 the right) */
export interface InterpTable {
  xs: number[];
  ys: number[];
  flags: number;
}

/** Node kind: an operation (opcode), constant 'k', parameter 'in', Interp table 'table' */
export type NodeOp = number | "k" | "in" | "table";

/** One node of the DAG. v only for constants, index only for parameters, table only for tables. */
export class GraphNode {
  readonly id: number;
  readonly op: NodeOp;
  readonly args: GraphNode[];
  readonly v: number;
  readonly index: number;
  readonly table: InterpTable | undefined;
  constructor(id: number, op: NodeOp, args: GraphNode[], v: number, index: number, table: InterpTable | undefined) {
    this.id = id;
    this.op = op;
    this.args = args;
    this.v = v;
    this.index = index;
    this.table = table;
  }
}

export class Graph {
  readonly nodes: GraphNode[] = [];
  private readonly byKey = new Map<string, GraphNode>();

  private intern(key: string, make: (id: number) => GraphNode): GraphNode {
    let n = this.byKey.get(key);
    if (n === undefined) {
      n = make(this.nodes.length);
      this.nodes.push(n);
      this.byKey.set(key, n);
    }
    return n;
  }
  k(v: number): GraphNode {
    return this.intern("k:" + bitsKey(v), (id) => new GraphNode(id, "k", [], v, -1, undefined));
  }
  input(index: number): GraphNode {
    return this.intern("in:" + String(index), (id) => new GraphNode(id, "in", [], Number.NaN, index, undefined));
  }
  /** Interp table: xs, ys and flags (bit 0 clamps left, bit 1 right), contiguous in the constant pool */
  table(xs: number[], ys: number[], flags: number): GraphNode {
    const key = "table:" + String(flags) + ":" + xs.map(bitsKey).join(",") + "|" + ys.map(bitsKey).join(",");
    return this.intern(key, (id) => new GraphNode(id, "table", [], Number.NaN, -1, { xs, ys, flags }));
  }
  /** One operation; if all operands are constants and it folds exactly, returns a constant. SELECT / AND / OR with a constant condition takes that side. */
  op(op: number, ...args: GraphNode[]): GraphNode {
    const konst = args.every((a) => a.op === "k");
    if (konst) {
      const v = fold(op, args[0]?.v ?? Number.NaN, args[1]?.v ?? Number.NaN, args[2]?.v ?? Number.NaN);
      if (v !== undefined) return this.k(v);
    }
    const a = args[0];
    const b = args[1];
    const c = args[2];
    if (a !== undefined && a.op === "k") {
      if (op === OP.Select) return truthy(a.v) ? b! : c!;
      if (op === OP.And) return truthy(a.v) ? b! : a;
      if (op === OP.Or) return truthy(a.v) ? a : b!;
    }
    if (op === OP.Select && b === c) return b!;
    return this.intern(String(op) + ":" + args.map((x) => String(x.id)).join(","), (id) => new GraphNode(id, op, args, Number.NaN, -1, undefined));
  }
}
