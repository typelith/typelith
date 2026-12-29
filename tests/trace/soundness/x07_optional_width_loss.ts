// Soundness probe x07_optional_width_loss. Criterion: "same as V8JS, or the output is a line prefix of the V8JS output and ends with TypeError".
const a = { x: 1, y: "s" };
const b: { x: number } = a;
const c: { x: number; y?: number } = b;
if (c.y !== undefined) console.log(c.y + 1, typeof c.y);
else console.log("none");
