// member access and method calls on union-typed receivers (the union is not flattened into a single-member view; core dispatches)
class A {
  y = 1;
  x = 0;
  m(): number {
    return this.y + 100;
  }
}
class C {
  z = "c";
  y = 2;
  m(): number {
    return this.y + 200;
  }
}
class D {
  y: number;
  constructor(y: number) {
    this.y = y;
  }
  get g(): number {
    return this.y * 10;
  }
  m(): number {
    return this.y + 300;
  }
}
class E extends D {
  override m(): number {
    return super.m() + 1000;
  }
}

function getY(o: A | C | D): number {
  return o.y;
}
function getYStruct(o: { y: number }): number {
  return o.y;
}
function setY(o: A | C | D, v: number): void {
  o.y = v;
}
function bump(o: A | C): number {
  o.y += 5;
  return o.y++;
}
function callM(o: A | C | D): number {
  return o.m();
}
function maybeY(o: A | C | null): number {
  return o === null ? -1 : o.y;
}

const xs: (A | C | D)[] = [new A(), new C(), new D(3), new E(4)];
let s = 0;
for (const o of xs) s += getY(o) + getYStruct(o) + callM(o);
console.log("sum", s);
for (const o of xs) setY(o, getY(o) * 2);
console.log(xs.map((o) => getY(o)).join(","));
const a = new A();
console.log(bump(a), a.y, bump(new C()));
console.log(maybeY(null), maybeY(new C()));

// unions of object literal shapes (discriminated unions)
type Shape = { kind: "circle"; r: number } | { kind: "rect"; w: number; h: number } | { kind: "dot" };
function area(sh: Shape): number {
  if (sh.kind === "circle") return 3 * sh.r * sh.r;
  if (sh.kind === "rect") return sh.w * sh.h;
  return 0;
}
const shapes: Shape[] = [{ kind: "circle", r: 2 }, { kind: "rect", w: 3, h: 4 }, { kind: "dot" }];
console.log(shapes.map((sh) => sh.kind + ":" + area(sh)).join(" "));

// unions mixing classes and object literals; a function-typed property is called with the receiver as this
type HasF = { f: (n: number) => number; base: number } | Fn;
class Fn {
  base = 7;
  f = (n: number): number => n * 2;
}
function viaF(h: HasF): number {
  return h.f(h.base);
}
console.log(viaF({ f: (n) => n + 1, base: 1 }), viaF(new Fn()));

// length on a union receiver: string, array, object with a length field
function len(v: string | number[] | { length: number }): number {
  return v.length;
}
console.log(len("abcd"), len([1, 2]), len({ length: 9 }));

// unions of accessors and fields
function gOrY(o: D | E): number {
  return o.g + o.y;
}
console.log(gOrY(new D(1)), gOrY(new E(2)));
