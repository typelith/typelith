// The name of a library function used as a value is its name in JavaScript.
console.log(Math.max.name, Number.parseFloat.name, parseInt.name, Array.isArray.name, Object.keys.name, String.fromCharCode.name);
console.log(Number.parseFloat, Math.sqrt, Array.isArray);
console.log([1, 4].map(Math.sqrt).join(), [Math.abs, Math.trunc, isNaN].map((f) => f.name).join());
const f = Math.min;
console.log(f.name);
class A { static max() {} }
console.log(A.max.name, "a".trim.name, [1].push.name, Date.now.name, Promise.resolve.name);
