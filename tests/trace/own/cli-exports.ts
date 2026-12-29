// lith:cli exports the same five values on the Node host and in the AOT std: parseArgs, styleText, inspect, stringWidth, isDeepStrictEqual
// (the host module used to re-export isDeepStrictEqual only). parseArgs / styleText / inspect are Node's own; stringWidth
// counts terminal cells (wide CJK / emoji = 2, combining marks, variation selectors and ANSI sequences = 0).
import { inspect, isDeepStrictEqual, parseArgs, stringWidth, styleText } from "lith:cli";
const parsed = parseArgs({
  args: ["-vv", "-nJoe", "--tag=A", "--tag", "B", "--", "-x"],
  allowPositionals: true,
  options: { verbose: { short: "v", type: "boolean" }, name: { short: "n", type: "string" }, tag: { type: "string", multiple: true } },
});
console.log(JSON.stringify(parsed.values), JSON.stringify(parsed.positionals));
console.log(JSON.stringify(styleText(["bold", "red"], "x", { validateStream: false })));
console.log(JSON.stringify(styleText("underline", "y", { validateStream: false })));
console.log([stringWidth(""), stringWidth("abc"), stringWidth("a界😀"), stringWidth("é"), stringWidth("\x1b[31mred\x1b[39m"), stringWidth("️"), stringWidth("ｗｉｄｅ")].join(" "));
console.log(inspect({ x: [1, "hi"], y: { z: { w: { v: 1 } } } }));
console.log(inspect({ y: { z: { w: { v: 1 } } } }, { depth: 0 }));
console.log(isDeepStrictEqual({ x: [1] }, { x: [1] }), isDeepStrictEqual({ x: [1] }, { x: [2] }));
try { parseArgs({ args: ["--unknown"] }); } catch (e) { console.log(e instanceof TypeError); }
