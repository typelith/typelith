// Soundness probe x29b_json_generic_str. Criterion: "same as V8JS, or the output is a line prefix of the V8JS output and ends with TypeError".
function load<T>(s: string): T { return JSON.parse(s); }
const str: string = load<string>("1");
console.log(str, typeof str);
