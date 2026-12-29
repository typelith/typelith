// Reads the protocol declarations of crates/lapis for the conformance tests in JavaScript.
import { readFileSync } from "node:fs";
import { stripRust } from "../gates/unsafe-boundary.mjs";

const wireUrl = new URL("../../crates/lapis/src/wire.rs", import.meta.url);
const rawWire = readFileSync(wireUrl, "utf8").replace(/^include!\("([^"]+)"\);$/gm, (_, rel) =>
  readFileSync(new URL(rel, wireUrl), "utf8"),
);
const rust = stripRust(rawWire);
function constants(text) {
  return Object.fromEntries([...text.matchAll(/^\s*pub const (\w+): u32 = (\d+);/gm)].map(([, name, value]) => [name, Number(value)]));
}

export const { VM_MAGIC } = constants(rust);
export function members(name) {
  for (const [, module, fields] of rust.matchAll(/^pub mod (\w+) \{([^}]*)\}/gm)) {
    if (module === name) return constants(fields);
  }
  throw new Error("Unknown Lapis enum " + name);
}

// Only repr(C) declarations have a stable field layout. Internal native
// renderer records can be reordered by rustc.
export const structs = new Map();
for (const [, name, body] of rust.matchAll(/^#\[repr\(C\)\]\n(?:#\[[^\n]+\]\n)*pub struct (\w+) \{([^}]*)\}/gm)) {
  // stripRust blanks the alias string. Only consume the attribute attached to a public field.
  const declarations = body.replace(/^ *#\[sab\(name = ""\)\]\n(?= *pub )/gm, "");
  const fields = declarations.trim().split("\n").filter(line => line.trim()).map(line => {
    const match = /^pub (\w+): (\w+),$/.exec(line.trim());
    if (!match) throw new Error(`Unexpected ${name} field: ${line}`);
    return [match[1], match[2]];
  });
  structs.set(name, fields);
}
