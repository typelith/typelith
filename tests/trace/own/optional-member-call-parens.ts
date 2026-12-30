// Parentheses end the short circuit of an optional chain, but `(a?.b)()` still calls b on a.
const a = { x: 7, b(): number { return this.x; }, inner: { y: 1, c(n: number): number { return this.y + n; } } };
console.log((a?.b)(), (a?.inner.c)(2), (a?.inner?.c)(3));
class K {
  v = 5;
  m(...xs: number[]) { return this.v + xs.length; }
  list = [(n: number) => n + 1];
  next(): K { return this; }
}
function opt(k: K | undefined) { return (k?.m)!(1, 2); }
console.log(opt(new K()));
try { opt(undefined); } catch (e) { console.log(e instanceof TypeError); }
const k: K | undefined = new K();
console.log((k?.["m"])(1), (k?.list[0])!(1), (k?.next().m)(), (k?.next)().v);
const order: string[] = [];
function get(): K | undefined { order.push("get"); return new K(); }
function arg() { order.push("arg"); return 1; }
console.log((get()?.m)!(arg()), order.join());
const missing: K | undefined = [k].find(() => false);
try { (missing?.m)!(1); } catch (e) { console.log(e instanceof TypeError); }
console.log((["b", "a"]?.join)("-"), ("abc"?.slice)(1));
