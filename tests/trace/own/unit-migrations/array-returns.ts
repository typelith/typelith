function numeric(): number[] { return [1.25, 2.5]; }
function refs(): number[] { const a: (number | undefined)[] = [3.75, 4.5]; return a as number[]; }
function chain(): number[] { return numeric(); }
function recur(n: number): number[] { if (n <= 0) return numeric(); return recur(n - 1); }
function generic<T>(v: T): T[] { const a: T[] = []; a.push(v); return a; }
function mixed(flag: boolean): number[] { if (flag) return numeric(); return refs(); }
function withFinally(flag: boolean): number[] { try { if (flag) return numeric(); } finally { if (flag) return refs(); } return numeric(); }
function withCatch(flag: boolean): number[] { try { if (flag) throw 1; } catch { return refs(); } return numeric(); }
function dynamic(f: () => number[]): number[] { return f(); }
const kept = chain();
const alias: unknown[] = kept as unknown[];
const weak = new WeakMap<unknown[], string>(); weak.set(kept as unknown[], "same");
function work(flag: boolean): void {
  const a = numeric(); const b = refs(); const c = chain(); const d = recur(2);
  const g = generic(5.25); const runtime = a.slice(); const allocated = new Array<number>(2);
  const m = mixed(flag); const t = withFinally(flag); const caught = withCatch(flag);
  const indirect = dynamic(numeric);
  console.log(a[0], b[0], c[0], d[0], g[0], runtime[0], allocated[0], m[0], t[0], caught[0], indirect[0]);
  const shared: unknown[] = a as unknown[];
  shared[1] = 8.5;
  a[2] = 9.75;
  console.log(a === shared, a[1], shared[2], a.length);
}
console.log(kept === alias, weak.get(alias));
alias[0] = 7.25;
console.log(kept[0]);
work(false); work(true);
