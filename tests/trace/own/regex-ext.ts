const r = /(?<word>a)(b)?/dg;
const m = r.exec("xax")!;
console.log(Object.keys(m).join(","), "index" in m, Object.hasOwn(m, "groups"));
console.log(Reflect.get(m, "index") as number, Reflect.get(m, "input") as string);
console.log(m.indices?.groups?.["word"] === m.indices?.[1]);
const copy = { ...m as object };
console.log(Reflect.get(copy, "index") as number, Reflect.get(copy, "input") as string,
  JSON.stringify(Reflect.get(copy, "groups") as unknown), JSON.stringify(Reflect.get(copy, "indices") as unknown));
const cloned = structuredClone(m);
console.log(cloned.index, cloned.input, cloned.groups?.["word"], cloned.indices?.groups?.["word"] === cloned.indices?.[1]);
console.log(Object.keys(m.indices!).join(","));
console.log(Object.keys(/a/.exec("a")!).join(","), Object.keys("aa".match(/a/g)!).join(","));
console.log("abac".replace(/a(.)/g, (a: string, ...args: unknown[]) => /a/.test(a) ? String(args[0]) : ""));
console.log("abc".replace(/(?<x>a)(b)/, "$<x>-$2-$&"));
const sticky = /(?<=a)b/y;
sticky.lastIndex = 1;
console.log(sticky.test("ab"), sticky.lastIndex, sticky.test("abab"), sticky.lastIndex);
for (const flags of ["gg", "vug", "!", "yyyy", "uZ", "ig"]) {
  try { console.log(new RegExp("x", flags).flags); }
  catch (err) { console.log(err instanceof SyntaxError); }
}

function at(re: RegExp, s: string, offset: number): void {
  re.lastIndex = offset;
  const hit = re.exec(s);
  console.log(re.source, re.flags, hit?.index, JSON.stringify(hit?.[0]), re.lastIndex);
  re.lastIndex = offset;
  console.log(re.test(s), re.lastIndex);
}
at(/b/y, "aab", 1);
at(/(?<=a)b/gy, "aab", 2);
at(/^b/y, "ab", 1);
at(/^b/my, "a\nb", 2);
at(/(?=b)/y, "aab", 1);
at(/(?=b)/y, "aab", 2);
at(/$/y, "ab", 2);
at(/$/y, "ab", 3);
at(/./y, "😀b", 1);
at(/./uy, "😀b", 1);
at(/b/vy, "😀b", 0);
at(/(?<=😀)b/vy, "😀b", 2);
at(/(\p{RGI_Emoji})+/vy, "x👍🏽👍", 1);
at(/[\p{Ll}--[a-z]]+/ivy, "ſß", 0);
at(/[\p{Ll}&&[a-z]]+/ivy, "ſß", 0);
