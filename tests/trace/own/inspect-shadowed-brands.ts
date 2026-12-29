export {};
function inspectShadows(): void {
  class Promise { value = 1; }
  class WeakMap { value = 2; }
  class WeakSet { value = 3; }
  for (const v of [new Promise(), new WeakMap(), new WeakSet()]) console.log(Object.keys(v), v, String(v));
}
console.log(Object.keys(Promise.resolve(1)), new WeakMap(), new WeakSet());
inspectShadows();
