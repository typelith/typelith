// Explicitly untyped control for json-parse-mismatch-typed. Assertions are separate from parsing.
interface P {
  x: number;
}
const texts = ['{"x":"one"}', "[1]", '{"x":1}', "null", '{"x":[1]}'];
for (const t of texts) {
  try {
    const p = JSON.parse<unknown>(t) as P | null;
    console.log("ok", p === null ? null : p.x);
  } catch (e) {
    if (e instanceof TypeError) console.log("TypeError", e.message);
    else if (e instanceof SyntaxError) console.log("SyntaxError", e.message);
  }
}
try {
  const xs = JSON.parse<unknown>('[1,"2",3]') as number[];
  console.log(xs.length);
} catch (e) {
  console.log((e as TypeError).message);
}
