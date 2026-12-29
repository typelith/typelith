// Soundness probe p14_logical_receiver. Criterion: "same as V8JS, or the output is a line prefix of the V8JS output and ends with TypeError".
function first<T extends string>(xs: T[], k: T): boolean { return xs[0]! === k && xs[0]! >= k; }
console.log(first(["b"], "b"));
