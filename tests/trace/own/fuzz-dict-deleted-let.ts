// fuzz2 (fuzz-mir.mjs dict family, seed 25576): after deleting a key from a dictionary, reading it and assigning the result to an existing `let` (whose declared type includes undefined)
// makes lith throw TypeError (value does not match its declared type); JS reads undefined. `const c = d[k]` and never-deleted keys work.
// Only assigning `d[k]` (k a constant of literal type) to a let throws; the `d.a` form works. Not fixed; the layer with the root cause is not located (see the fuzz2 receipt).
type D = Record<string, number | string | undefined>;
function viaLet(): string { const d: D = { x: 1 }; const k = "a"; let cur = d[k]; d[k] = "!"; delete d[k]; cur = d[k]; return String(cur === undefined) + "/" + String(cur ?? "N"); }
function viaDot(): string { const d: D = { x: 1 }; let cur = d.a; d.a = "!"; delete d.a; cur = d.a; return String(cur === undefined) + "/" + String(cur ?? "N"); }
function viaConst(): string { const d: D = { x: 1 }; const k = "a"; d[k] = "!"; delete d[k]; const c = d[k]; return String(c === undefined) + "/" + String(c ?? "N"); }
for (const f of [viaLet, viaDot, viaConst]) {
  try { console.log(f.name, f()); } catch (e) { console.log(f.name, "threw", e instanceof TypeError); }
}
