// String.prototype.{replace,replaceAll,split,match,matchAll,search} with RegExp arguments
// (packages/std/src/text/regexp.ts: the compile-time matchers find the positions, the runtime substitutes
// and calls replacer functions).
function show(m: (string | undefined)[] | null): string {
  return m === null ? "null" : JSON.stringify(m);
}

const date = /(?<y>\d{4})-(?<m>\d{2})-(?<d>\d{2})/g;
const text = "from 2024-01-31 to 2025-12-01, not 99-1-1";
console.log(text.replace(date, "$3/$2/$1"));
console.log(text.replace(date, "$<d>.$<m>.$<y>"));
console.log(text.replace(date, "[$&|$`|$']").length);
console.log(text.replace(date, "$$1 $0 $4 $10 $01 $<nope> $<"));
console.log(text.replace(/\d+/, "#"), text.replaceAll(/\d+/g, "#"));
console.log(text.replace(date, (m: string, y: unknown, mo: unknown, d: unknown, off: unknown) => `${d}${mo}${y}@${off}`));
console.log("a-b_c d".replace(/[-_ ](\w)/g, (_m: string, c: unknown) => (c as string).toUpperCase()));
console.log("aaa".replace(/a*?/g, "-"), "abc".replace(/(?:)/g, "."), "😀😀".replace(/(?:)/gu, "|"));
console.log("x".replace(/(y)?x/, "[$1]"), "x".replace(/(y)?x/, (_m: string, y: unknown) => String(y)));
try {
  "abc".replaceAll(/b/, "x");
} catch (e) {
  console.log(e instanceof TypeError);
}

// split
console.log(JSON.stringify("a, b,c ,d".split(/\s*,\s*/)));
console.log(JSON.stringify("a1b22c333".split(/(\d+)/)));
console.log(JSON.stringify("a1b22c333".split(/(\d)(x)?/, 4)));
console.log(JSON.stringify("abc".split(/(?:)/)), JSON.stringify("".split(/x/)), JSON.stringify("".split(/(?:)/)));
console.log(JSON.stringify("a😀b".split(/(?:)/u)), JSON.stringify("one  two\tthree\nfour".split(/\s+/)));
console.log(JSON.stringify("a,b,c".split(/,/, 0)), JSON.stringify("a,b,c".split(/,/, 2)));

// match / matchAll / search
console.log(show("The Quick Brown Fox".match(/[A-Z]/g)));
console.log(show("no digits".match(/\d/g)), show("x9y".match(/(\d)/)));
console.log(show("a.b.c".match(".")), "a.b.c".search("\\."), "abc".search(/z/));
const g = /(\w)(\d)/g;
g.lastIndex = 3;
for (const mm of "a1 b2 c3 d4".matchAll(g)) console.log(show(mm));
console.log(g.lastIndex, [..."k1k2".matchAll(/k(\d)/g)].map((x) => x[1]).join("+"));
console.log("non-global call");
try {
  "abc".matchAll(/b/);
  console.log("unexpected iterator");
} catch (e) {
  console.log(e instanceof TypeError);
}

const sticky = /\d/gy;
sticky.lastIndex = 2;
const digits = "0a12x3".matchAll(sticky);
sticky.lastIndex = 0;
console.log("first digit", digits.next().value![0], sticky.lastIndex);
sticky.lastIndex = 5;
console.log("second digit", digits.next().value![0], sticky.lastIndex);
console.log("gap", digits.next().done, digits.next().done, digits.next().value, sticky.lastIndex);
console.log("empty", Array.from("a😀b".matchAll(/(?:)/gu), (m) => m.index).join(","));

const letters = "ab".repeat(50_000).matchAll(/./g);
console.log("before loop");
for (const letter of letters) {
  console.log("break", letter[0], letter.index, letter.input.length);
  break;
}
const [second] = letters;
console.log("resumed", second![0], second!.index);
console.log("take", letters.take(2).map((m) => m.index).toArray().join(","));

// a longer subject (several batches of matches)
const long = "ab".repeat(300) + "!";
console.log(long.replace(/b/g, (m: string) => m.toUpperCase()).slice(0, 12), (long.match(/a/g) ?? []).length);
console.log(long.split(/b/).length, long.search(/!/));

// a RegExp used inside a replacer for the same subject
const word = /\w+/g;
const vowel = /[aeiou]/g;
console.log("hello brave new world".replace(word, (w: string) => String((w.match(vowel) ?? []).length)));
