// @deviation: #36 — A tagged template's template object and its raw array are not frozen: a write through a cast to a mutable array succeeds (V8JS throws TypeError)
function id(s: TemplateStringsArray, ..._v: unknown[]): TemplateStringsArray {
  return s;
}
function site(): TemplateStringsArray {
  return id`a${1}b`;
}
const s = site();
const w = s as unknown as string[];
try {
  w.push("x");
  console.log("push ok", w.length);
} catch (e) {
  console.log("push threw", e instanceof TypeError);
}
try {
  w[0] = "z";
  console.log("write ok", site()[0]);
} catch (e) {
  console.log("write threw", e instanceof TypeError);
}
const r = s.raw as unknown as string[];
try {
  r.push("y");
  console.log("raw push ok", site().raw.length);
} catch (e) {
  console.log("raw push threw", e instanceof TypeError);
}
// the identity of the site's object is unaffected
console.log(site() === s, site().raw === s.raw);
