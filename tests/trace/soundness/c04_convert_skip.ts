// Soundness probe c04_convert_skip. Criterion: "same as V8JS, or the output is a line prefix of the V8JS output and ends with TypeError".
const u: unknown = "hello";
console.log(u as number, typeof (u as number));
const arr: unknown[] = [u as number];
console.log(arr[0]);
