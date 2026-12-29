// Soundness probe p07_json_absent. Criterion: "same as V8JS, or the output is a line prefix of the V8JS output and ends with TypeError".
const o = JSON.parse<{ x: number; s: string }>('{}');
console.log(o.x, o.s);
