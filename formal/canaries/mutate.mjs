// node mutate.mjs <1|2|A9|ext|meta> <formal dir>: inject a mutation into a throw-away copy of the Lean sources.
import { readFileSync, writeFileSync } from 'node:fs';
const [n, dir] = process.argv.slice(2);
const file = n === "ext" || n === "meta" ? `${dir}/${n}.lean` :
  n === "A9" ? `${dir}/LithFormal/EmitTs.lean` : `${dir}/LithFormal/EngineTypes/Subtype.lean`;
let text = readFileSync(file, 'utf8');
const edit = (from, to) => {
  if (!text.includes(from)) throw Error(`canary ${n}: anchor not found: ${from}`);
  if (text.indexOf(from) !== text.lastIndexOf(from) || from === to) throw Error(`canary ${n}: ambiguous or inert edit`);
  text = text.replace(from, to);
};
if (n === '1') {
  // A string literal is a subtype of `number`.
  edit("  | .string value =>\n    match sup with\n    | .string => true\n", "  | .string value =>\n    match sup with\n    | .string => true\n    | .number => true\n");
} else if (n === '2') {
  // `(A | B) & C` fits every upper bound: the shape of `(string | number) & Row(ADMITS_STRING) <: never`.
  edit("|| rec arm supId)", "|| true)");
} else if (n === 'A9') {
  edit("for (let k = 0; k < n; k++) if (!p(k))", "for (let k = 1; k < n; k++) if (!p(k))");
} else if (n === 'ext') {
  edit("| .ext v => if declared then m else", "| .ext v => if declared then { m with ext := some VAL_UNDEFINED } else");
} else if (n === 'meta') {
  edit("r.added[tid - r.base.length]?.map project", "r.base[0]?.map project");
} else throw Error('unknown canary');
writeFileSync(file, text);
