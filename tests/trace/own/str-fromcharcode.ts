// String.fromCharCode and building strings from codes.
console.log(String.fromCharCode(72, 105), String.fromCharCode(), String.fromCharCode(0x263a));
console.log(String.fromCharCode(65 + 65536), String.fromCharCode(97.9), String.fromCharCode(-1).charCodeAt(0));
let alpha = "";
for (let c = 97; c < 97 + 26; c++) alpha += String.fromCharCode(c);
console.log(alpha);
function caesar(s: string, k: number): string {
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 97 && c <= 122) out += String.fromCharCode(((c - 97 + k) % 26) + 97);
    else if (c >= 65 && c <= 90) out += String.fromCharCode(((c - 65 + k) % 26) + 65);
    else out += s[i];
  }
  return out;
}
const enc = caesar("Hello, World!", 13);
console.log(enc, caesar(enc, 13));
