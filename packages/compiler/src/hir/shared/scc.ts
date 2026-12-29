// Strongly connected components (iterative Tarjan), for the type graph (fe/assemble/types-canon.ts), the module graph
// (fe/plan.ts) and the graph of direct calls in MIR (mir/facts/m2-escape.ts).

/**
 * The vertices are 1..nodeCount; the edges of v are `edgeTargets[edgeOffsets[v] .. edgeOffsets[v + 1])`, targets out of range are ignored.
 * `sccs` comes in reverse topological order (what is pointed at first); `inCycle[v]`: v's component has other vertices, or v an edge to itself.
 * `postorder`, when given, is filled with the vertices in the order the depth-first search leaves them (roots by number, edges in array order).
 */
export function stronglyConnected(
  nodeCount: number,
  edgeOffsets: Int32Array,
  edgeTargets: Int32Array,
  postorder?: number[],
): { readonly inCycle: Uint8Array; readonly sccs: readonly (readonly number[])[] } {
  const index = new Int32Array(nodeCount + 1).fill(-1);
  const low = new Int32Array(nodeCount + 1);
  const onStack = new Uint8Array(nodeCount + 1);
  const inCycle = new Uint8Array(nodeCount + 1);
  const tarjanStack: number[] = [];
  const workNode: number[] = [];
  const workEdgePos: number[] = [];
  const sccs: number[][] = [];
  let counter = 0;

  for (let root = 1; root <= nodeCount; root++) {
    if (index[root]! >= 0) continue;
    index[root] = counter;
    low[root] = counter;
    counter++;
    tarjanStack.push(root);
    onStack[root] = 1;
    workNode.push(root);
    workEdgePos.push(edgeOffsets[root]!);

    while (workNode.length > 0) {
      const top = workNode.length - 1;
      const v = workNode[top]!;
      const ePos = workEdgePos[top]!;
      const eEnd = edgeOffsets[v + 1]!;

      if (ePos < eEnd) {
        workEdgePos[top] = ePos + 1;
        const w = edgeTargets[ePos]!;
        if (w <= 0 || w > nodeCount) continue;
        if (w === v) inCycle[v] = 1;
        if (index[w]! < 0) {
          index[w] = counter;
          low[w] = counter;
          counter++;
          tarjanStack.push(w);
          onStack[w] = 1;
          workNode.push(w);
          workEdgePos.push(edgeOffsets[w]!);
        } else if (onStack[w] !== 0 && index[w]! < low[v]!) {
          low[v] = index[w]!;
        }
        continue;
      }

      workNode.pop();
      workEdgePos.pop();
      postorder?.push(v);
      if (workNode.length > 0) {
        const parent = workNode[workNode.length - 1]!;
        if (low[v]! < low[parent]!) low[parent] = low[v]!;
      }

      if (low[v] === index[v]) {
        const comp: number[] = [];
        for (;;) {
          const w = tarjanStack.pop()!;
          onStack[w] = 0;
          comp.push(w);
          if (w === v) break;
        }
        if (comp.length > 1) {
          for (let i = 0; i < comp.length; i++) inCycle[comp[i]!] = 1;
        }
        sccs.push(comp);
      }
    }
  }

  return { inCycle, sccs };
}
