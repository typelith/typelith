// JSON.stringify string escaping: quotes, backslash, control characters, lone surrogates.
console.log(JSON.stringify('say "hi"'));
console.log(JSON.stringify("back\\slash /slash"));
console.log(JSON.stringify("tab\tnl\ncr\rbs\bff\f"));
console.log(JSON.stringify("\u0000\u0001\u001f\u007f"));
console.log(JSON.stringify("lone \ud800 high, lone \udc00 low, pair 😀"));
console.log(JSON.stringify("   é ü 中文"));
let all = "";
for (let c = 0; c < 40; c++) all += String.fromCharCode(c);
console.log(JSON.stringify(all));
console.log(JSON.stringify(["a\"b", "c\\d"]));
console.log(JSON.stringify({ "we\"ird": 1, "new\nline": 2 }));
