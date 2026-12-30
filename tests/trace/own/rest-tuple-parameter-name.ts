// The message about a callback whose rest parameter does not fit names the parameter: here the third one, of a partly bound function.
function f(a: number, b = 2, ...c: number[]): number { return a + b + c.length; }
console.log([1, 2, 3].map(f.bind(null, 1)).join(" "));
