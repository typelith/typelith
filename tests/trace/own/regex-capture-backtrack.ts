const words = /(?<word>[a-z]+?)\b\s+\k<word>/giy;
const text = "Same SAME";
console.log(words.test(text), words.lastIndex);
console.log(words.test(text), words.lastIndex);
const reset = /(?:(x)|y)+/.exec("xy");
console.log(reset?.[0], reset?.[1]);
console.log("axxb".replace(/(?<=a)x+(?=b)/, "!"));
console.log(/^.$/su.test("😀"), /^.$/s.test("😀"));
