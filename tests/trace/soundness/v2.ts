// Soundness probe v2. Criterion: "same as V8JS, or the output is a line prefix of the V8JS output and ends with TypeError".
const a: unknown[] = [1, 2];
a.push("x");
console.log(a[2], typeof a[2]);
const b = [1, 2] as (number | string)[];
b.push("y");
console.log(b[2], typeof b[2]);
function mk(): (number | string)[] { return [1, 2]; }
const c = mk(); c.push("z"); console.log(c[2], typeof c[2]);
