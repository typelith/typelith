// Rust ABI end-to-end coverage; also runs unchanged with the default runtime.
console.log("hello");
const value = 12.5;
console.log(value + 0.25, value * 2, Math.sqrt(81), (1.25).toFixed(1), parseInt("42", 10));
const text = "héllo🙂";
console.log(text.length, text.slice(1, 4), text.indexOf("llo"), text.toUpperCase(), "a" + text);
const values = [1, 2, 3];
values.push(4);
values[1] = 7;
console.log(values.length, values.join(","), values.map(x => x * 2).join(","));
const map = new Map<string, number>();
map.set("a", 1); map.set("b", 2); map.set("a", 3);
const set = new Set<number>([1, 2, 2]);
console.log(map.size, map.get("a"), map.has("b"), set.size, set.has(2));
const weakKey = { x: 1 };
const weak = new WeakMap<object, number>([[weakKey, 7]]);
console.log(weak.get(weakKey), weak.delete(weakKey), weak.has(weakKey));
Promise.resolve(3).then(x => console.log("promise", x + 1));
queueMicrotask(() => console.log("microtask"));
console.log("sync");
const cancelled = setTimeout(() => console.log("cancelled timer ran"), 1);
clearTimeout(cancelled);
let ticks = 0;
const interval = setInterval(() => {
  ticks++;
  if (ticks === 2) {
    clearInterval(interval);
    console.log("timer", ticks);
    Promise.resolve(4).then(x => console.log("timer promise", x));
  }
}, 1);
