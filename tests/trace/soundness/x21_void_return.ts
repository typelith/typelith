// Soundness probe x21_void_return. Criterion: "same as V8JS, or the output is a line prefix of the V8JS output and ends with TypeError".
const f: () => void = () => 42;
const r = f();
console.log(r);
const g: (x: number) => void = (x: number) => x * 2;
console.log(g(3), typeof g(3));
