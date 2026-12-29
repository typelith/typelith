// A /y and /g loop over one long non-ASCII string (the UTF-8 transcode is kept between execs); results must be
// exactly the per-exec ones, including lookbehind, captures, surrogate pairs and a lone surrogate.
const text = "héllo 😀 wörld ".repeat(120) + "tail";
function tokens(re: RegExp, s: string): string {
  let n = 0;
  let last = "";
  let sum = 0;
  for (let m = re.exec(s); m !== null; m = re.exec(s)) {
    n++;
    last = m[0] + "@" + m.index;
    sum += m.index + m[0].length;
    if (m[0].length === 0) re.lastIndex++;
    if (n > 100000) break;
  }
  return n + " " + last + " " + sum;
}
console.log(tokens(/\S+|\s+/uy, text));
console.log(tokens(/(\p{L}+)|(.)/uy, text));
console.log(tokens(/(?<=é)l+/g, text));
console.log(tokens(/(?<=😀 )\w/gu, text));
console.log(tokens(/[^ ]+/vy, text));
const lone = "ab".repeat(200) + "\ud800" + "cd".repeat(200);
console.log(tokens(/./sy, lone), tokens(/./suy, lone));
const sticky = /é|😀/y;
const out: string[] = [];
for (let i = 0; i < 30; i++) { sticky.lastIndex = i; out.push(sticky.test(text) ? "1" : "0"); }
console.log(out.join(""));
