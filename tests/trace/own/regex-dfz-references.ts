// @deviation: #60 — regress 0.12.0 \k<name> after disjoint duplicate named groups compiles to alternative numeric references. An unmatched group accepts empty, so xy can match x instead of failing (parse.rs:1716).
// Keep Node 26.12.1 output as the oracle until the upstream fix ships.
for (const input of ["xx", "xy", "yy", "y"]) {
  const re = new RegExp("(?:(?<a>x)|(?<a>y))\\k<a>", "d");
  const m = re.exec(input);
  console.log(input, JSON.stringify(m), m === null ? "-" : JSON.stringify(m.groups));
  console.log(JSON.stringify(input.split(re)), input.replace(re, "<$<a>>"));
}
for (const input of ["aab", "b", "bb"]) {
  console.log(JSON.stringify(new RegExp("(?<a>(?<b>a)|(?<b>b))\\k<b>", "g").exec(input)));
}
