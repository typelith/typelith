// Which properties a class value has: `static #x` is none, and a write to an inherited static makes a property of the subclass.
class C {
  static #secret = "s";
  static shown = 1;
  static #hidden() { return "h"; }
  static get #acc() { return "a"; }
  static read(): string { return C.#secret + C.#hidden() + C.#acc; }
}
console.log(Object.keys(C), Object.values(C), Object.entries(C), C.read());
console.log({ ...C }, Object.hasOwn(C, "#secret"), "#secret" in C, "shown" in C);
for (const k in C) console.log(k);

class B { static v = 1; static w = "w"; static m() { return "B.m"; } }
class D extends B {}
class E extends D {}
interface HasV { v: number }
function set(o: HasV, v: number) { o.v = v; }
function get(o: HasV) { return o.v; }
console.log(get(D), get(E));
set(D, 42);
console.log(D.v, get(D), B.v, get(B), E.v, get(E));
console.log(Object.keys(D), Object.keys(B), Object.hasOwn(D, "v"), Object.hasOwn(E, "v"));
set(B, 7);
console.log(B.v, D.v, E.v, get(E));
set(E, 9);
console.log(B.v, D.v, E.v);
function add(o: HasV) { o.v += 1; return o.v; }
console.log(add(E), add(D), add(B));



function call(o: { m(): string }) { return o.m(); }
console.log(call(B), call(D), call(E));
class G { static s = 0; static set z(v: number) { G.s = v; } static get z() { return G.s + 1; } }
class H extends G {}
function setZ(o: { z: number }) { o.z = 5; return o.z; }
console.log(setZ(H), G.s);
