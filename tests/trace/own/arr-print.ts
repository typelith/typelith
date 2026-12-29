// console.log of arrays of primitives (Node util.inspect format).
console.log([1, 2, 3]);
console.log([]);
console.log(["a", "b"]);
console.log([true, false]);
console.log([1.5, -0, NaN, Infinity]);
console.log([[1, 2], [3]]);
console.log("label", [4, 5]);
const ys: number[] = [];
for (let i = 0; i < 5; i++) ys.push(i * i);
console.log(ys);
