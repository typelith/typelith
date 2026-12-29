// Soundness probe x28_discriminant_alias. Criterion: "same as V8JS, or the output is a line prefix of the V8JS output and ends with TypeError".
type S = { k: "n"; v: number } | { k: "s"; v: string };
const o: S = { k: "n", v: 1 };
const alias: { k: string; v: number | string } = o;
alias.k = "s";
alias.v = "x";
console.log(o.k === "n" ? "n-branch" : "s-branch", o.v + 1, typeof o.v);
