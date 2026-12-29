interface Options { n: number; a?: number }
function show(p: Options): void {
  console.log(p.n, "a" in p, p.a);
}
function write(p: Options): void { p.a = 3; }
function run(flag: boolean, key: "a"): void {
  const p: Options = { n: 1 };
  const alias: Options = p;
  write(alias);
  show(p);
  delete p.a;
  show(p);
  const q: Options = { n: 2 };
  q[key] = 4;
  show(q);
  const r: Options = { n: 3 };
  Object.assign(r, { a: 5 });
  show(flag ? r : { n: 4 });
  const s: Options = { ...r, n: 6 };
  show(s);
  const t: Options = { n: 7, a: 8 };
  delete t.a;
  console.log(t.a, "a" in t);
}
run(true, "a");
run(false, "a");
