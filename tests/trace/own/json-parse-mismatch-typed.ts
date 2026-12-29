// @deviation: #20 — JS JSON.parse never validates against T; the typed conversion throws a TypeError on a kind mismatch.
interface P {
  x: number;
}
const texts = ['{"x":"one"}', "[1]", '{"x":1}', "null", '{"x":[1]}'];
for (const t of texts) {
  try {
    const p: P = JSON.parse(t);
    console.log("ok", p.x);
  } catch (e) {
    if (e instanceof TypeError) console.log("TypeError", e.message);
    else if (e instanceof SyntaxError) console.log("SyntaxError", e.message);
  }
}
try {
  const xs: number[] = JSON.parse('[1,"2",3]');
  console.log(xs.length);
} catch (e) {
  console.log((e as TypeError).message);
}
