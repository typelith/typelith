// A variable assigned inside a closure: tsc's flow-narrowed type of later reads (undefined) is not trusted.
let a;
(function () { a = "checked"; })();
console.log(a !== "checked", a);
function f(): void {
  let b;
  const set = (): void => { b = 42; };
  set();
  console.log(b === 42, b);
  let c: string | null = null;
  const g = (): void => { c = "set"; };
  g();
  console.log(c);
}
f();
let n = 0;
let s;
[1, 2].forEach((x) => { n += x; s = `last ${x}`; });
console.log(n, s);
