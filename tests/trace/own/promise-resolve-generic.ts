// Promise.resolve on a generic PromiseLike<T>: the lib's one overload
// resolve<T>(value: T | PromiseLike<T>): Promise<T> needs no Awaited<T>; concrete values and promises as before.
function wrap<T>(p: PromiseLike<T>, k: (v: T) => void): void {
  Promise.resolve(p).then((v) => k(v));
}
wrap<number>(Promise.resolve(41), (v) => console.log(v + 1));
Promise.resolve("s").then((s) => console.log(s.length));
Promise.resolve(Promise.resolve(7)).then((n) => console.log(n * 2));
Promise.resolve().then(() => console.log("void"));
