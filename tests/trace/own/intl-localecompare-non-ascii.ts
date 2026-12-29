// characters beyond ASCII in String#localeCompare and Intl.Collator (ICU4X): secondary comparison of accents, language tailoring (zh pinyin)
const pairs = [["é", "f"], ["résumé", "resume"], ["a", "é"], ["Ångström", "Zebra"], ["中", "文"], ["ä", "b"], ["ß", "ss"]];
for (const p of pairs) console.log(JSON.stringify(p), p[0]!.localeCompare(p[1]!), p[0]!.localeCompare(p[1]!, "zh-CN"), new Intl.Collator("en", { sensitivity: "base" }).compare(p[0]!, p[1]!));
console.log(["zebra", "Ångström", "apple", "中文", "éclair", "Zoo"].sort((a, b) => a.localeCompare(b)).join(","));
