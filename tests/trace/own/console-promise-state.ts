// A promise is printed with its state and its value.
console.log(Promise.resolve(1), new Promise<number>(() => {}), Promise.resolve({ a: [1, 2] }), Promise.resolve("s"), [Promise.resolve(undefined)]);
const rejected = Promise.reject(new RangeError("r"));
rejected.catch(() => {});
const five = Promise.reject(5);
five.catch(() => {});
console.log(five, { a: { b: { c: Promise.resolve(3), d: 1 } } });
const self: { p?: unknown } = {};
self.p = Promise.resolve(self);
console.log(self);
const long = "0123456789".repeat(4);
console.log(Promise.resolve([long, long]), Promise.resolve(new Map([["k", Promise.resolve(1)]])));
