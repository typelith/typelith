export function unescapeTsvField(s: string): string | null {
  if (s === "\\0") return null;
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (c === "\\" && i + 1 < s.length) {
      const n = s[++i]!;
      out += n === "t" ? "\t" : n === "n" ? "\n" : n === "r" ? "\r" : n;
    } else {
      out += c;
    }
  }
  return out;
}
