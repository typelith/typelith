// RE-3: btoa / atob, URL percent-encoding, URLSearchParams.toString, String.prototype.concat and String.raw build their
// results in a string builder (no quadratic concatenation); the output must be byte-identical.
let latin = "";
for (let i = 0; i < 256; i++) latin += String.fromCharCode(i);
const enc = btoa(latin);
console.log(enc.length, enc.slice(0, 24), enc.slice(-12));
console.log(atob(enc) === latin, atob(" QUJD\nRA== ") + "|" + btoa("") + "|" + btoa("a") + "|" + btoa("ab") + "|" + btoa("abc"));
try { btoa("Ā"); } catch (e) { console.log((e as Error).name); }
try { atob("a"); } catch (e) { console.log((e as Error).name); }
const u = new URL("https://usér:p ss@example.com:8080/a b/中文/%7e?q=1 2&x=é#fr ag");
console.log(u.href);
console.log(u.username, u.password, u.host, u.pathname, u.search, u.hash);
const sp = new URLSearchParams();
sp.append("k 1", "v+2&é\u{1F600}");
sp.append("é", "~!'()*");
sp.append("lone\ud800", "x");
console.log(sp.toString());
console.log([...new URLSearchParams("a=%C3%A9&b=%F0%9F%98%80&c=%ZZ&d=%E4%B8&e=+x")].join("|"));
console.log(new URL("http://a/\ud800b").pathname, new URL("data:text/plain,é x").pathname);
console.log("ab".concat(), "ab".concat("cd", "", "é"), "".concat("x"));
const tag = (s: TemplateStringsArray, ...v: unknown[]) => String.raw(s, ...v);
console.log(tag`a\n${1}b\t${"c"}d`, String.raw({ raw: ["x", "y", "z"] }, 1, 2, 3), String.raw({ raw: [] }));
