// String replace / replaceAll with a string pattern: the text before, between and after the matches, the template's
// literal runs and the $& / $` / $' spans are copied as whole ranges (std __StrBuf.range).
// Boundaries: empty spans, `$` at the end, unknown `$` sequences, one-byte and two-byte sources and replacements,
// surrogate pairs and lone surrogates, a replacer function, results longer than the builder's first buffer.
function show(label: string, v: string): void {
  console.log(label, JSON.stringify(v), v.length);
}
function codes(v: string): string {
  const out: string[] = [];
  for (let i = 0; i < v.length; i++) out.push(v.charCodeAt(i).toString(16));
  return out.join(" ");
}
function sum(v: string): number {
  let h = 0;
  for (let i = 0; i < v.length; i++) h = (h * 31 + v.charCodeAt(i)) % 1000000007;
  return h;
}

show("dollar", "a-b-c".replaceAll("-", "[$$|$&|$`|$']"));
show("first", "a-b-c".replace("-", "<$'$`>"));
show("tail $", "x.y".replace(".", "end$"));
show("other $", "x.y".replace(".", "$1$0$x$<n>$"));
show("only $", "abc".replaceAll("b", "$"));
show("$$ at end", "abc".replaceAll("b", "$$"));
show("runs", "aXbXc".replaceAll("X", "lit$&lit$$lit"));
show("adjacent", "XXX".replaceAll("X", "$'"));
show("match at 0", "Xab".replace("X", "$`|$'"));
show("match at end", "abX".replace("X", "$`|$'"));
show("whole", "abc".replace("abc", "[$&$&]"));
show("empty pattern", "ab".replaceAll("", "$&-"));
show("empty pattern replace", "ab".replace("", "<$'>"));
show("empty replacement", "aaa".replaceAll("a", ""));
show("no match", "abc".replace("z", "$&"));
show("empty source", "".replaceAll("", "$`x$'"));
show("wide source", "héllo wörld".replaceAll("o", "0"));
show("wide replacement", "hello".replaceAll("l", "ł"));
show("wide both", "日本語の本".replaceAll("本", "[$&]"));
show("wide template run", "a.b".replace(".", "→$&←"));
show("astral", "a😀b😀c".replaceAll("😀", "$`"));
show("astral pattern span", "x😀y".replace("😀", "$'$&$`"));
console.log("lone", codes("a\ud800b\udc00c".replaceAll("b", "$`")));
console.log("lone template", codes("a-b".replace("-", "\udc00$&\ud800")));
console.log("pair split", codes("😀".replace("\ude00", "$`")));
show("function", "a1b2c3".replaceAll("b", (m: string, at: number, s: string) => "<" + m + at + s.length + "é>"));
show("function $ literal", "abc".replace("b", () => "$&$$"));

// longer than the first buffer (the source length), growing more than once
const long = "ab".repeat(5000);
const r1 = long.replaceAll("b", "üü");
console.log("long", r1.length, sum(r1), r1.slice(0, 7), r1.slice(-7));
const r2 = "ab".repeat(300).replaceAll("a", "$'");
console.log("long $'", r2.length, sum(r2));
const r3 = ("é" + "x".repeat(3000)).replace("é", "e");
console.log("ascii after wide", r3.length, sum(r3), r3.slice(0, 4));
const r4 = ("x".repeat(3000) + "é").replace("x", "$'");
console.log("wide tail span", r4.length, sum(r4));
