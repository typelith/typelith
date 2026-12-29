// SB-3: a plain `function` has an own `prototype`; arrow functions, methods and plain async functions do not;
// class values and generator functions do.
function decl(a: number): number {
  return a + 1;
}
const expr = function (a: number): number {
  return a + 2;
};
const named = function inner(a: number): number {
  return a + 3;
};
const arrow = (a: number): number => a + 4;
async function asyncFn(): Promise<number> {
  return 5;
}
function* gen(): Generator<number> {
  yield 6;
}
class K {
  m(): number {
    return 7;
  }
  static s(): number {
    return 8;
  }
}
const obj = {
  meth(): number {
    return 9;
  },
  arrow: (): number => 10,
  fn: function (): number {
    return 11;
  },
};
function show(label: string, f: (...a: never[]) => unknown): void {
  console.log(label, Object.hasOwn(f, "prototype"), Object.hasOwn(f, "name"), Object.hasOwn(f, "length"), Object.keys(f).length);
}
show("decl", decl);
show("expr", expr);
show("named", named);
show("arrow", arrow);
show("async", asyncFn);
show("gen", gen);
show("method", obj.meth);
show("obj-arrow", obj.arrow);
show("obj-fn", obj.fn);
show("static", K.s);
show("proto-method", new K().m);
console.log(Object.hasOwn(K, "prototype"), Object.hasOwn(K, "s"), Object.hasOwn(K, "m"));
console.log(decl(1), expr(1), named(1), arrow(1), obj.meth(), obj.arrow(), obj.fn(), K.s(), new K().m(), [...gen()].join(","));
asyncFn().then((v) => console.log(v));
