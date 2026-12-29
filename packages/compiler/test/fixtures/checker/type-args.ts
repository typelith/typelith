function ident<T>(x: T): T {
  return x;
}
function pair<A, B>(a: A, b: B): string {
  return String(a) + "/" + String(b);
}
const xs = new Array<number>();
xs.push(ident<number>(4));
const m = new Map<string, number>();
m.set("k", 1);
console.log(ident<string>("s"), pair<number, boolean>(1, true), xs.length, m.get("k"));
