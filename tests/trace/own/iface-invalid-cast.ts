// Regression: structural flow facts at a merge must not imply nominal class identity.
interface Shape { w: number; area(k: number): number; }

class A implements Shape {
  w: number;
  constructor(w: number) { this.w = w; }
  area(k: number): number { return this.w * k; }
}
class B implements Shape {
  h: number; w: number;
  constructor(w: number) { this.h = w + 2; this.w = w; }
  area(k: number): number { return this.h * k + this.w; }
}
class C implements Shape {
  name: string; x: number; w: number;
  constructor(w: number) { this.name = "c"; this.x = 3; this.w = w; }
  area(k: number): number { return this.x + k - this.w; }
}
class D implements Shape {
  w: number; d: number;
  constructor(w: number) { this.w = w; this.d = w * 3; }
  area(k: number): number { return this.d - k; }
}

function run(objs: Shape[], n: number): number {
  let s = 0;
  for (let i = 0; i < n; i++) {
    const o = objs[i & 7]!;
    let value = 0;
    const k = i & 15;
    if (o instanceof A) value = o.w * k;
    else if (o instanceof B) value = o.h * k + o.w;
    else if (o instanceof C) value = o.x + k - o.w;
    else if (o instanceof D) value = o.d - k;
    else value = o.area(k);
    s += value + o.w;
  }
  return s;
}

const objs: Shape[] = [new A(0), new B(1), new C(2), new D(3), new A(4), new B(5), new C(6), new D(7)];
console.log("iface-poly4", run(objs, 32) + run(objs, 32));

// Siblings: inherited layout and a structural object that reaches the fallback call.
class Child extends B {}
const plain: Shape = { w: 7, area: (k: number): number => k + 11 };
console.log("other receivers", run([new Child(9)], 1), run([plain], 1));

function writeAfterMerge(o: Shape | undefined): number {
  if (o === undefined) return -1;
  let n = 0;
  if (o instanceof A) n = o.w;
  else if (o instanceof B) n = o.h;
  else n = o.area(2);
  o.w += 1;
  return n + o.w + o.area(3);
}
console.log("merged write/call", writeAfterMerge(new A(2)), writeAfterMerge(new B(3)), writeAfterMerge(plain), writeAfterMerge(undefined));
