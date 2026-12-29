// String-heavy loops: a StringBuilder class, word wrapping, run-length encoding, base64.
class StringBuilder {
  private parts: string[] = [];
  private len = 0;
  append(s: string): StringBuilder {
    this.parts.push(s);
    this.len += s.length;
    return this;
  }
  appendLine(s: string): StringBuilder {
    return this.append(s).append("\n");
  }
  appendCode(c: number): StringBuilder {
    return this.append(String.fromCharCode(c));
  }
  length(): number {
    return this.len;
  }
  toString(): string {
    const s = this.parts.join("");
    this.parts = [s];
    return s;
  }
}
const sb = new StringBuilder();
for (let i = 0; i < 26; i++) sb.appendCode(65 + i);
sb.appendLine("").append("end");
console.log(sb.length(), sb.toString());
function wrap(text: string, width: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const w of text.split(" ")) {
    if (line.length === 0) line = w;
    else if (line.length + 1 + w.length <= width) line += " " + w;
    else {
      lines.push(line);
      line = w;
    }
  }
  if (line.length > 0) lines.push(line);
  return lines;
}
const lorem = "the quick brown fox jumps over the lazy dog and then keeps running far away into the distant hills";
for (const l of wrap(lorem, 24)) console.log("|" + l.padEnd(24) + "|");
function rle(s: string): string {
  const b = new StringBuilder();
  let i = 0;
  while (i < s.length) {
    let j = i;
    while (j < s.length && s[j] === s[i]) j++;
    b.append(String(j - i)).append(s[i]!);
    i = j;
  }
  return b.toString();
}
function unrle(s: string): string {
  const b = new StringBuilder();
  let num = 0;
  for (const c of s) {
    const code = c.charCodeAt(0);
    if (code >= 48 && code <= 57) num = num * 10 + (code - 48);
    else {
      b.append(c.repeat(num));
      num = 0;
    }
  }
  return b.toString();
}
const raw = "aaaabbbcccccccccccdaaa" + "z".repeat(15);
const enc = rle(raw);
console.log(enc, unrle(enc) === raw);
const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
function base64(bytes: number[]): string {
  const b = new StringBuilder();
  for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes[i]! << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    b.append(B64[(n >> 18) & 63]!).append(B64[(n >> 12) & 63]!);
    b.append(i + 1 < bytes.length ? B64[(n >> 6) & 63]! : "=");
    b.append(i + 2 < bytes.length ? B64[n & 63]! : "=");
  }
  return b.toString();
}
function ascii(s: string): number[] {
  const out: number[] = [];
  for (let i = 0; i < s.length; i++) out.push(s.charCodeAt(i));
  return out;
}
for (const s of ["", "f", "fo", "foo", "foob", "fooba", "foobar", "Hello, World!"]) console.log(JSONish(s), base64(ascii(s)));
function JSONish(s: string): string {
  return '"' + s + '"';
}
let big = "";
for (let i = 0; i < 2000; i++) big += i % 7 === 0 ? "\n" : String.fromCharCode(97 + (i % 26));
console.log(big.length, big.split("\n").length, big.lastIndexOf("z"));
