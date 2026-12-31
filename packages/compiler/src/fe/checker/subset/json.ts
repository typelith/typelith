// A JSON file is a module of its data: the rules of the subset are about code, and all that they ask of it is that Node reads it.
import * as q from "lith:native:checker";
import type { Node } from "../checker.gen.ts";
import { RULES } from "./rules.ts";
import type { Subset } from "./context.ts";

/** TypeScript reads comments, trailing commas and more in a JSON file; `JSON.parse`, which makes the value here as in Node, does not. */
export function jsonFileRules(s: Subset, file: Node): void {
  const text = q.sourceSlice(file, 0, q.end(file)), at = errorAt(text);
  if (at < 0) return;
  const pos = new TextEncoder().encode(text.slice(0, at)).length;
  s.found.push({ pos, end: pos + 1, code: RULES.jsonText.code, message: RULES.jsonText.message });
}

const TOKEN = /([{}[\]:,])|("(?:[^"\\\x00-\x1f]+|\\["\\/bfnrt]|\\u[0-9a-fA-F]{4})*")|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null/y;
const SPACE = /[ \t\n\r]*/y;

/** Where the text stops being JSON; -1 when all of it is. */
function errorAt(text: string): number {
  // What closes the objects and arrays that are open, and what may come next.
  const open: string[] = [];
  let expect: "value" | "first" | "key" | ":" | "more" = "value", at = text.startsWith("\uFEFF") ? 1 : 0;
  for (;;) {
    SPACE.lastIndex = at;
    SPACE.exec(text);
    at = SPACE.lastIndex;
    TOKEN.lastIndex = at;
    const m = TOKEN.exec(text);
    if (m === null) return at === text.length && expect === "more" && open.length === 0 ? -1 : at;
    const sign = m[1], inObject = open.at(-1) === "}";
    if (sign === "}" || sign === "]") {
      if (open.pop() !== sign || expect !== "more" && expect !== "first") return at;
      expect = "more";
    } else if (expect === "key" || expect === "first" && inObject) {
      if (m[2] === undefined) return at;
      expect = ":";
    } else if (expect === ":") {
      if (sign !== ":") return at;
      expect = "value";
    } else if (expect === "more") {
      if (sign !== "," || open.length === 0) return at;
      expect = inObject ? "key" : "value";
    } else if (sign === "{" || sign === "[") {
      open.push(sign === "{" ? "}" : "]");
      expect = "first";
    } else if (sign === undefined) expect = "more";
    else return at;
    at = TOKEN.lastIndex;
  }
}
