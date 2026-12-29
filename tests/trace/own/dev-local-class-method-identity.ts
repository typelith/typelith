// @deviation: #11 — A local class is one class, so its method values are allocated per read (JS: one per class evaluation)
function mk(): { f(): number } {
  class L {
    f(): number {
      return 1;
    }
  }
  return new L();
}
const a = mk();
const b = mk();
const c = class {
  g(): number {
    return 2;
  }
};
const x = new c();
// JS: false true true (different evaluations differ; reads within one evaluation are the same function)
console.log(a.f === b.f, a.f === a.f, x.g === x.g);
console.log(a.f.call(b), x.g());
