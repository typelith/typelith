const u = new URL(" \thtt\nps://😀:p@ss@[::1]/😀?x=~#z\r ");
const p = u.searchParams;
console.log(u.href);
for (let i = 0; i < 256; i++) p.append("k", "😀 a");
console.log(p.size, u.search.length, u.href.length);
p.delete("k");
u.pathname = "/new";
console.log(u.href, u.search);
p.append("pending", "1");
u.search = "?fresh=2";
console.log(p.toString(), u.href);
p.append("pending", "2");
u.href = "https://example.org/?next";
console.log(p === u.searchParams, p.toString(), u.href);
p.delete("next");
console.log(u.href, URL.canParse("https://[::g]/"), new URL("x://😀/a").href);
for (const input of ["Zg", "Zg= \n=", "Zm8=", "/w==", "A", "AA=", "A===", "AA=A", "AA==A", "AAAA=", "AA\v=="]) {
  try {
    console.log(btoa(atob(input)));
  } catch (e) {
    console.log((e as DOMException).name);
  }
}
