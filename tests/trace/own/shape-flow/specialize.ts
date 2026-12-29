interface Options {
  n: number;
  extra?: number;
  a?: number;
  b?: number;
  c?: number;
  d?: number;
  e?: number;
  f?: number;
  g?: number;
  h?: number;
}
function score(p: Options): number {
  let s = p.n;
  if ("extra" in p) s += p.extra ?? 0;
  if ("a" in p) s += p.a ?? 0;
  if ("b" in p) s += p.b ?? 0;
  if ("c" in p) s += p.c ?? 0;
  if ("d" in p) s += p.d ?? 0;
  if ("e" in p) s += p.e ?? 0;
  if ("f" in p) s += p.f ?? 0;
  if ("g" in p) s += p.g ?? 0;
  if ("h" in p) s += p.h ?? 0;
  return s;
}
function evaluate(n: number): void {
  console.log(score({ n }), score({ extra: 5, n }), score({ get n() { return n + 1; }, h: 8 }));
}
evaluate(2);
