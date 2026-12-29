// TDZ of module-level let / const read through arrow functions, methods, object literal methods and static initializers throws ReferenceError.
function readW(): number { try { return w; } catch (e) { console.log("K.s", e instanceof ReferenceError); return -1; } }
const early = (): number => v + 1;
class K {
  static s: number = readW();
  get(): number { return v; }
}
try { console.log(early()); } catch (e) { console.log("early", e instanceof ReferenceError); }
try { console.log(new K().get()); } catch (e) { console.log("K.get", e instanceof ReferenceError); }
const objs = { f(): string { return t; } };
try { console.log(objs.f()); } catch (e) { console.log("objs.f", e instanceof ReferenceError); }
let v = 10;
const w = 20;
let t: string = "t";
console.log(early(), new K().get(), K.s, objs.f(), w);
let n: number | undefined;
console.log(n);
