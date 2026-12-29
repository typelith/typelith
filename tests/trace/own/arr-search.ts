// indexOf / lastIndexOf / includes (SameValueZero for includes).
const a = [1, 2, 3, 2, 1, NaN];
console.log(a.indexOf(2), a.indexOf(2, 2), a.indexOf(9), a.lastIndexOf(2), a.lastIndexOf(1));
console.log(a.includes(3), a.includes(4), a.indexOf(NaN), a.includes(NaN));
const z = [0];
console.log(z.indexOf(-0), z.includes(-0));
const s = ["x", "y", "z", "y"];
console.log(s.indexOf("y"), s.lastIndexOf("y"), s.includes("w"), s.indexOf("z", -1));
