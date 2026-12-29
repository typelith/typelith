// Soundness probe x22_json_infer. Criterion: "same as V8JS, or the output is a line prefix of the V8JS output and ends with TypeError".
const v: number = JSON.parse('"s"');
console.log(v, typeof v);
