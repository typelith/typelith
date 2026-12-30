// Every read of a class, a function or an object of the library gives the same value.
const same = (a: unknown, b: unknown): boolean => a === b;
class Mine {}
console.log(same(Object, Object), same(Date, Date), same(Map, Map), same(WeakMap, WeakMap), same(Promise, Promise), same(Error, Error), same(URL, URL));
console.log(same(Array, Array), same(Number, Number), same(String, String), same(Mine, Mine), same(RegExp, RegExp), same(Uint8Array, Uint8Array), same(AbortController, AbortController));
console.log(same(Intl.NumberFormat, Intl.NumberFormat), same(Intl, Intl), same(Math.max, Math.max), same(TextEncoder, TextEncoder), same(Set, Set), same(Boolean, Boolean));
console.log(typeof Object, new Set<unknown>([Object, Object]).size, [Object as unknown].includes(Object));
