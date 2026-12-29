// `o[k]` with a finite string-literal union key, `k as Key` checks of such unions, and string `switch`es dispatch on the
// string's header hash (literal keys, runtime-built keys whose hash is not computed yet, non-ASCII keys, colliding hashes).
interface Style {
  color?: string; width?: number; height?: number; margin?: number; padding?: number; opacity?: number; display?: string; flex?: number;
  "écart"?: number; kpumzf?: string; kjplpp?: string;
}
type Key = keyof Style;
function read(s: Style, k: Key): string { return String(s[k]); }
function write(s: Style, k: Key, v: number): void { (s as Record<Key, unknown>)[k] = v; }
function copy(src: Style): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(src)) out[k] = src[k as Key];
  return out;
}
const st: Style = { color: "red", width: 3, flex: 1, "écart": 7, kpumzf: "first", kjplpp: "second" };
const keys: Key[] = ["color", "width", "height", "margin", "padding", "opacity", "display", "flex", "écart", "kpumzf", "kjplpp"];
for (const k of keys) console.log(k, read(st, k));
// keys built at run time: their header hash is still 0 when they are first dispatched on
const parts = ["wi", "dth", "kp", "umzf", "kj", "plpp", "é", "cart"];
for (let i = 0; i < parts.length; i += 2) {
  const k = (parts[i]! + parts[i + 1]!) as Key;
  console.log("built", k, read(st, k));
}
write(st, "margin", 4);
write(st, ("pad" + "ding") as Key, 2);
console.log(JSON.stringify(copy(st)));
function kind(word: string): string {
  switch (word) {
    case "apple": case "pear": case "plum": return "fruit";
    case "kale": case "leek": return "vegetable";
    case "kpumzf": return "collision-a";
    case "kjplpp": return "collision-b";
    case "été": return "season";
    default: return "unknown";
  }
}
for (const w of ["apple", "plum", "leek", "kpumzf", "kjplpp", "été", "kpumzg", "", "ap" + "ple"]) console.log(w, kind(w));
// a key widened to string, and a union that contains plain string: no literal-union dispatch, same results
const dict: Record<string, number> = { a: 1, b: 2 };
function wide(k: string): number | undefined { return dict[k]; }
type Loose = "a" | "b" | string;
function loose(k: Loose): number | undefined { return dict[k]; }
console.log(wide("a"), wide("z"), loose("b"), loose("q"));
