// The length of a tuple at run time is not the length of its type: a spread takes the elements that are there.
function f(a: number, b: number, c = 0): string { return `${a} ${b} ${c}`; }
function g(...xs: number[]) { return xs.join(); }
function h(a: number, b: number, c: number, d?: number) { return `${a} ${b} ${c} ${d}`; }
class A { m(a: number, b: number) { return `A ${a} ${b}`; } }
class B extends A { override m(a: number, b: number, c = 0) { return `B ${a} ${b} ${c}`; } }
class C { constructor(readonly a: number, readonly b: number, readonly c = 0) {} }
class D extends C {
  constructor() {
    const t: [number, number] = [1, 2];
    t.push(3);
    super(...t);
  }
}
class S {
  static s(a: number, b: number, c = 0) { return a + b + c; }
  #p(a: number, b: number, c = 0) { return a + b + c; }
  p() {
    const t: [number, number] = [1, 2];
    t.push(3);
    return this.#p(...t);
  }
}

function longer() {
  const t: [number, number] = [1, 2];
  t.push(3);
  console.log(f(...t));
  const view: readonly [number, number] = t;
  console.log([...view].length, [0, ...view, 9].join());
  const copy: [number, number] = [...t];
  console.log(copy.length);

  // the arguments after a spread move with it
  console.log(g(...t, 9), g(0, ...view), h(...t, 9), f(0, ...([t[0]] as [number])));

  // the callee may take more than its type says
  const narrow: (a: number, b: number) => string = f;
  console.log(narrow(...t), narrow.call(undefined, ...t), narrow.apply(undefined, t), narrow.bind(undefined, ...t)());
  const objects: A[] = [new A(), new B()];
  for (const o of objects) console.log(o.m(...t));
  const make: new (a: number, b: number) => C = C;
  console.log(new C(...t).c, new D().c, new make(...t).c, S.s(...t), new S().p());

  // library functions
  const out: number[] = [];
  console.log(out.push(...t), out, Math.max(...t), String.fromCharCode(65, ...t).length);
}
longer();

function shorter() {
  const t: [number, number] = [1, 2];
  t.pop();
  console.log([...t].length, [...t, 7].join(), g(...t, 5));
}
shorter();

// an array literal in place has the length it shows
console.log(f(...[1, 2]), f(...([4, 5, 6] as const)), g(...[1, 2], 3), [...[1, 2], 3]);
