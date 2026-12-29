// Soundness probe x17_filter_guard_lie. Criterion: "same as V8JS, or the output is a line prefix of the V8JS output and ends with TypeError".
const xs: (number | string)[] = [1, "s"];
const ns = xs.filter((x): x is number => true);
for (const n of ns) console.log(n + 1);
const f = xs.find((x): x is number => x === "s");
if (f !== undefined) console.log(f + 1);
