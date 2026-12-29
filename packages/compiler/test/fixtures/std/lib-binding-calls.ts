const numbers = [1, 2];
console.log(numbers.push(3, 4), numbers[3]);
const text = "Az";
console.log(text.charCodeAt(1), text.charCodeAt(2));
console.log(Math.imul(-3, 7), Math.clz32(1), Math.fround(16777217));
console.log(Math.abs(-5), Math.floor(-1.25), Math.ceil(-1.25), Math.trunc(-1.25), Math.sqrt(49));
const O = Object;
const copy = O.assign({ a: 1, b: 0 }, { b: 2 });
console.log(copy.a, copy.b);
