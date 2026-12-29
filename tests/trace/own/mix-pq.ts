// A binary-heap priority queue used for Dijkstra's shortest paths and a task scheduler.
class PriorityQueue<T> {
  private heap: T[] = [];
  constructor(private less: (a: T, b: T) => boolean) {}
  size(): number {
    return this.heap.length;
  }
  push(x: T): void {
    const h = this.heap;
    h.push(x);
    let i = h.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (!this.less(h[i]!, h[p]!)) break;
      const t = h[i]!;
      h[i] = h[p]!;
      h[p] = t;
      i = p;
    }
  }
  pop(): T | undefined {
    const h = this.heap;
    if (h.length === 0) return undefined;
    const top = h[0]!;
    const last = h.pop()!;
    if (h.length > 0) {
      h[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < h.length && this.less(h[l]!, h[m]!)) m = l;
        if (r < h.length && this.less(h[r]!, h[m]!)) m = r;
        if (m === i) break;
        const t = h[i]!;
        h[i] = h[m]!;
        h[m] = t;
        i = m;
      }
    }
    return top;
  }
}
const pq = new PriorityQueue<number>((a, b) => a < b);
for (const x of [5, 3, 8, 1, 9, 2, 7, 1, 0, 6]) pq.push(x);
const drained: number[] = [];
while (pq.size() > 0) drained.push(pq.pop()!);
console.log(drained.join(" "), pq.pop());
interface Edge {
  to: number;
  w: number;
}
const n = 7;
const adj: Edge[][] = [];
for (let i = 0; i < n; i++) adj.push([]);
function addEdge(a: number, b: number, w: number): void {
  adj[a]!.push({ to: b, w });
  adj[b]!.push({ to: a, w });
}
addEdge(0, 1, 7);
addEdge(0, 2, 9);
addEdge(0, 5, 14);
addEdge(1, 2, 10);
addEdge(1, 3, 15);
addEdge(2, 3, 11);
addEdge(2, 5, 2);
addEdge(3, 4, 6);
addEdge(4, 5, 9);
const dist: number[] = [];
const prev: number[] = [];
for (let i = 0; i < n; i++) {
  dist.push(Infinity);
  prev.push(-1);
}
dist[0] = 0;
const q = new PriorityQueue<{ node: number; d: number }>((a, b) => a.d < b.d);
q.push({ node: 0, d: 0 });
while (q.size() > 0) {
  const cur = q.pop()!;
  if (cur.d > dist[cur.node]!) continue;
  for (const e of adj[cur.node]!) {
    const nd = cur.d + e.w;
    if (nd < dist[e.to]!) {
      dist[e.to] = nd;
      prev[e.to] = cur.node;
      q.push({ node: e.to, d: nd });
    }
  }
}
console.log(dist.join(","));
function path(t: number): string {
  const p: number[] = [];
  for (let v = t; v !== -1; v = prev[v]!) p.unshift(v);
  return p.join("->");
}
console.log(path(4), path(6));
class Task {
  constructor(public name: string, public priority: number, public seq: number) {}
}
const tasks = new PriorityQueue<Task>((a, b) => (a.priority !== b.priority ? a.priority > b.priority : a.seq < b.seq));
const names = ["write", "test", "deploy", "review", "plan", "fix"];
names.forEach((nm, i) => tasks.push(new Task(nm, nm.length % 3, i)));
const order: string[] = [];
for (let t = tasks.pop(); t !== undefined; t = tasks.pop()) order.push(`${t.name}:${t.priority}`);
console.log(order.join(" "));
