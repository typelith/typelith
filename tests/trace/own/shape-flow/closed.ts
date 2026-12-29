interface Options { n: number; a?: number | undefined; missing?: number }
function read(p: Options): void {
  console.log(p.n, p.a, "a" in p, p.missing, "missing" in p);
}
function computed(p: Options): void {
  console.log(p.n, p.a, "a" in p, p.missing, "missing" in p);
}
function run(n: number): void {
  read({ n, a: undefined });
  computed({ get n() { return n + 1; }, a: n });
}
run(7);
