// Soundness probe x29a_json_generic_num. Criterion: "same as V8JS, or the output is a line prefix of the V8JS output and ends with TypeError".
function load<T>(s: string): T { return JSON.parse(s); }
const n: number = load<number>('"s"');
console.log(n + 1, typeof n);
