// Layered flowcharts (a subset of Mermaid), the same on every host. Node coordinates are the top-left corner.
import type { DiagramEdge, DiagramNode, FlowchartLayout } from '../host/protocol/contract.js';

type Pair = [number, number];

function textWidth(s: string): number {
  let w = 0;
  for (const c of s) w += c.codePointAt(0)! < 128 ? 8 : 16;
  return w;
}

const SHAPES: { open: string; close: string; shape: string }[] = [
  { open: '([', close: '])', shape: 'stadium' },
  { open: '((', close: '))', shape: 'circle' },
  { open: '(', close: ')', shape: 'round' },
  { open: '[', close: ']', shape: 'rect' },
  { open: '{', close: '}', shape: 'diamond' },
];

const word = (s: string): string => /^[^\s;]*/.exec(s)![0];

class Parser {
  s = '';
  readonly nodes: DiagramNode[] = [];
  readonly edges: DiagramEdge[] = [];
  readonly arcs: Pair[] = [];
  private readonly ids = new Map<string, number>();
  direction = 'TD';

  /** Reads one node at the head of `s` and returns its index. */
  node(): number {
    const s = this.s.trimStart();
    let end = 0;
    for (const c of s) {
      const rest = s.slice(end);
      if (rest.startsWith('--') || rest.startsWith('-.') || !/^[\p{Alphabetic}\p{N}_-]/u.test(c)) break;
      end += c.length;
    }
    if (end === 0) throw new Error(`Expected node at ${s}`);
    const id = s.slice(0, end);
    this.s = s.slice(end).trimStart();
    let index = this.ids.get(id);
    if (index === undefined) {
      index = this.nodes.length;
      this.ids.set(id, index);
      this.nodes.push({ id, label: id, shape: 'rect', x: 0, y: 0, width: 0, height: 0 });
    }
    for (const { open, close, shape } of SHAPES) {
      if (!this.s.startsWith(open)) continue;
      const rest = this.s.slice(open.length);
      // Quotes protect a label that holds its own closing mark.
      const quoted = /^\s*"([^"]*)"\s*/.exec(rest);
      const whole = quoted !== null && rest.startsWith(close, quoted[0].length);
      const at = whole ? quoted[0].length : rest.indexOf(close);
      if (at < 0) throw new Error(`Missing ${close}`);
      const node = this.nodes[index]!;
      node.label = whole ? quoted[1]! : rest.slice(0, at).trim().replace(/^"+|"+$/g, '');
      node.shape = shape;
      this.s = rest.slice(at + close.length).trimStart();
      break;
    }
    return index;
  }

  line(line: string): void {
    this.s = line.split('%%')[0]!.trim();
    while (this.s !== '') {
      if (this.s.startsWith(';')) {
        this.s = this.s.slice(1).trimStart();
        continue;
      }
      const token = word(this.s);
      if (token === 'graph' || token === 'flowchart') {
        this.s = this.s.slice(token.length).trimStart();
        const direction = word(this.s);
        if (direction !== 'TD' && direction !== 'TB' && direction !== 'RL' && direction !== 'LR') {
          throw new Error(`Invalid direction ${direction}`);
        }
        this.direction = direction;
        this.s = this.s.slice(direction.length).trimStart();
        continue;
      }
      let a = this.node();
      while (this.s !== '' && !this.s.startsWith(';')) {
        const style = ['-->', '-.->', '==>', '---'].find(p => this.s.startsWith(p));
        if (style === undefined) throw new Error(`Expected edge at ${this.s}`);
        this.s = this.s.slice(style.length).trimStart();
        let label = '';
        if (this.s.startsWith('|')) {
          const at = this.s.indexOf('|', 1);
          if (at < 0) throw new Error('Missing |');
          label = this.s.slice(1, at);
          this.s = this.s.slice(at + 1);
        }
        const b = this.node();
        this.edges.push({ from: this.nodes[a]!.id, to: this.nodes[b]!.id, style, label, d: '', points: '', lx: 0, ly: 0 });
        this.arcs.push([a, b]);
        a = b;
      }
    }
  }
}

// Reverse DFS finish order gives an acyclic orientation even for disconnected cycles.
function ranks(n: number, arcs: Pair[]): number[] {
  const adj: number[][] = Array.from({ length: n }, () => []);
  for (const [a, b] of arcs) adj[a]!.push(b);
  const seen: boolean[] = new Array<boolean>(n).fill(false);
  const order: number[] = [];
  for (let root = 0; root < n; root++) {
    const stack: { v: number; exit: boolean }[] = [{ v: root, exit: false }];
    while (stack.length > 0) {
      const { v, exit } = stack.pop()!;
      if (exit) order.push(v);
      else if (!seen[v]) {
        seen[v] = true;
        stack.push({ v, exit: true });
        for (const u of adj[v]!) stack.push({ v: u, exit: false });
      }
    }
  }
  for (const [a, b] of arcs) adj[b]!.push(a);
  const rank: number[] = new Array<number>(n).fill(0);
  for (let i = order.length - 1; i >= 0; i--) {
    const v = order[i]!;
    seen[v] = false;
    for (const u of adj[v]!) if (seen[u]) rank[u] = Math.max(rank[u]!, rank[v]! + 1);
  }
  return rank;
}

function place(g: FlowchartLayout, arcs: Pair[]): void {
  const horizontal = g.direction === 'LR' || g.direction === 'RL';
  const rank = ranks(g.nodes.length, arcs);
  let deepest = 0;
  for (const r of rank) deepest = Math.max(deepest, r);
  const layers: number[][] = Array.from({ length: deepest + 1 }, () => []);
  rank.forEach((r, i) => layers[r]!.push(i));
  // An edge over several layers runs through one routing point in each of them.
  const paths: number[][] = [];
  for (const [a, b] of arcs) {
    const route = [a];
    const step = rank[a]! < rank[b]! ? 1 : -1;
    let r = rank[a]!;
    while (Math.abs(r - rank[b]!) > 1) {
      r += step;
      if (rank.length > 100000) throw new Error('Too many routing points');
      layers[r]!.push(rank.length);
      route.push(rank.length);
      rank.push(r);
    }
    route.push(b);
    paths.push(route);
  }
  const neighbors: number[][] = Array.from({ length: rank.length }, () => []);
  for (const path of paths) {
    for (let i = 0; i + 1 < path.length; i++) {
      const u = path[i]!, v = path[i + 1]!;
      neighbors[u]!.push(v);
      neighbors[v]!.push(u);
    }
  }
  // Each sweep uses only the adjacent layer already visited. Stable
  // sorting preserves ties and the order of disconnected nodes.
  const pos: number[] = new Array<number>(rank.length).fill(0);
  const barycenter: number[] = new Array<number>(rank.length).fill(0);
  for (let sweep = 0; sweep < 4; sweep++) {
    const down = sweep % 2 === 0;
    for (let i = 0; i < layers.length; i++) {
      const r = down ? i : layers.length - 1 - i;
      const layer = layers[r]!;
      if (i > 0) {
        const previous = down ? r - 1 : r + 1;
        layer.forEach((v, j) => {
          let count = 0;
          let sum = 0;
          for (const u of neighbors[v]!) {
            if (rank[u] === previous) {
              count++;
              sum += pos[u]!;
            }
          }
          barycenter[v] = count === 0 ? j : sum / count;
        });
        layer.sort((a, b) => barycenter[a]! - barycenter[b]!);
      }
      layer.forEach((v, j) => { pos[v] = j; });
    }
  }
  // Work in flow and transverse coordinates until the last projection.
  const size: Pair[] = Array.from({ length: rank.length }, (): Pair => [0, 12]);
  g.nodes.forEach((n, i) => {
    const w = Math.max(textWidth(n.label) + 32, 64);
    n.width = n.shape === 'diamond' ? w * 1.6 : w;
    n.height = n.shape === 'circle' ? w : n.shape === 'diamond' ? 76 : 44;
    size[i] = horizontal ? [n.width, n.height] : [n.height, n.width];
  });
  let label = 0;
  for (const e of g.edges) label = Math.max(label, textWidth(e.label));
  const gap = horizontal ? 64 + label : 72;
  const pad = 48 + label / 2;
  const spans = layers.map(layer => layer.reduce((sum, v) => sum + size[v]![1] + 44, 0) - 44);
  const cross = spans.reduce((widest, span) => Math.max(widest, span), 0) + 2 * pad;
  let flow = pad;
  const centers: Pair[] = Array.from({ length: rank.length }, (): Pair => [0, 0]);
  layers.forEach((layer, i) => {
    let depth = 0;
    for (const v of layer) depth = Math.max(depth, size[v]![0]);
    let x = (cross - spans[i]!) / 2;
    for (const v of layer) {
      centers[v] = [flow + depth / 2, x + size[v]![1] / 2];
      x += size[v]![1] + 44;
    }
    flow += depth + gap;
  });
  flow += pad - gap;
  const project = (a: number, b: number): Pair => (g.direction === 'LR' ? [a, b] : g.direction === 'RL' ? [flow - a, b] : [b, a]);
  g.width = horizontal ? flow : cross;
  g.height = horizontal ? cross : flow;
  g.nodes.forEach((n, i) => {
    const [x, y] = project(centers[i]![0], centers[i]![1]);
    n.x = x - n.width / 2;
    n.y = y - n.height / 2;
  });
  g.edges.forEach((e, index) => {
    const path = paths[index]!;
    // An edge that goes back where an earlier one came from would lie on it: bow it aside.
    const [from, to] = arcs[index]!;
    const aside = from !== to && arcs.slice(0, index).some(([a, b]) => a === to && b === from) ? 36 : 0;
    let tip: Pair = [0, 0];
    let tangent: Pair = [0, 0];
    for (let i = 0; i + 1 < path.length; i++) {
      const u = path[i]!, v = path[i + 1]!;
      let [a, b] = centers[u]!;
      let [c, d] = centers[v]!;
      const sign = c > a ? 1 : -1;
      a += sign * size[u]![0] / 2;
      c -= sign * size[v]![0] / 2;
      let start: Pair, h: Pair, k: Pair, end: Pair;
      if (u === v) {
        const [x, y] = centers[u]!;
        const right = x + size[u]![0] / 2;
        const bottom = y + size[u]![1] / 2;
        start = project(right, y);
        h = project(right + 54, y);
        k = project(x, bottom + 54);
        end = project(x, bottom);
      } else {
        const mid = (a + c) / 2;
        start = project(a, b);
        h = project(mid, b + aside);
        k = project(mid, d + aside);
        end = project(c, d);
      }
      if (i === 0) e.d = `M${start[0]} ${start[1]}`;
      e.d += ` C${h[0]} ${h[1]} ${k[0]} ${k[1]} ${end[0]} ${end[1]}`;
      if (i === Math.floor((path.length - 2) / 2)) {
        e.lx = (start[0] + 3 * h[0] + 3 * k[0] + end[0]) / 8;
        e.ly = (start[1] + 3 * h[1] + 3 * k[1] + end[1]) / 8;
      }
      tip = end;
      tangent = [end[0] - k[0], end[1] - k[1]];
    }
    if (e.style !== '---') {
      const [x, y] = tip;
      const [dx, dy] = tangent;
      const len = Math.hypot(dx, dy);
      const a = dx / len, b = dy / len;
      e.points = `${x},${y} ${x - 10 * a - 5 * b},${y - 10 * b + 5 * a} ${x - 10 * a + 5 * b},${y - 10 * b - 5 * a}`;
    }
  });
}

/** A source it cannot draw comes back empty, with `error` saying why. */
export function layoutFlowchart(source: string): FlowchartLayout {
  try {
    const parser = new Parser();
    for (const line of source.split('\n')) parser.line(line);
    if (parser.nodes.length === 0) throw new Error('Empty flowchart');
    const g: FlowchartLayout = {
      direction: parser.direction, width: 0, height: 0, error: '', nodes: parser.nodes, edges: parser.edges,
    };
    place(g, parser.arcs);
    return g;
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    return { direction: '', width: 0, height: 0, error: error.message, nodes: [], edges: [] };
  }
}
