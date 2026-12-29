// URLSearchParams and the URL setters: the four construction forms, add / delete / change / lookup, sorting, encoding, linkage with URL
const p = new URLSearchParams("?a=1&b=2&a=3&c&=x&d=%20%2B+y&e=%E4%B8%AD&f=%zz");
console.log(p.toString(), p.size);
console.log(p.get("a"), p.getAll("a").join(","), p.get("c"), p.get(""), p.get("d"), p.get("e"), p.get("f"), p.get("nope"));
console.log(p.has("a"), p.has("a", "3"), p.has("a", "9"), p.has("z"));
p.append("b", "x y&z=w");
p.set("a", "only");
p.delete("c");
p.delete("b", "2");
console.log(p.toString());
p.sort();
console.log(p.toString());
for (const [k, v] of p) console.log("entry", k, v);
p.forEach((v, k) => console.log("each", k, v));
console.log([...p.keys()].join(","), [...p.values()].join(","));

console.log(new URLSearchParams({ email: "a+b@c.d", q: "中 文", s: "~!'()*-._" }).toString());
console.log(new URLSearchParams([["x", "1"], ["x", "2"]]).toString());
console.log(new URLSearchParams(new URLSearchParams("k=v")).toString());
console.log(new URLSearchParams("").toString(), new URLSearchParams().size);

const u = new URL("https://example.com/path?x=1#h");
const sp = u.searchParams;
sp.set("to", "a b/c");
sp.append("redirect_uri", "https://x.y/cb?z=1");
console.log(u.href, u.search);
sp.delete("x");
sp.delete("to");
sp.delete("redirect_uri");
console.log(u.href, JSON.stringify(u.search));
u.search = "?q=1&r=2";
console.log(sp.get("q"), sp.size, u.searchParams === sp);
u.search = "";
console.log(u.href, sp.size);

const w = new URL("http://user:pw@host:8080/p/q?s#f");
w.protocol = "https";
console.log(w.href);
w.protocol = "foo";
console.log(w.href);
w.port = "443";
console.log(w.href, JSON.stringify(w.port));
w.port = "70000";
console.log(w.href);
w.port = "";
w.host = "other.example:81";
console.log(w.href);
w.hostname = "third";
console.log(w.href);
w.username = "a b";
w.password = "p@ss:";
console.log(w.href);
w.pathname = "/x y/../z";
console.log(w.href);
w.hash = "frag ment";
console.log(w.href);
w.hash = "";
w.search = "a=1 2";
console.log(w.href);
w.href = "http://reset/";
console.log(w.href, w.searchParams.size);
try {
  w.href = "not a url";
} catch (e) {
  console.log("href", e instanceof TypeError);
}
const m = new URL("mailto:x@y");
m.pathname = "z";
m.host = "h";
console.log(m.href);
const f = new URL("file:///a/b");
f.host = "server";
console.log(f.href);
f.host = "localhost";
console.log(f.href);
const o = new URL("https://a/p");
o.searchParams.set("k", "v");
o.hash = "x";
console.log(o.toString(), o.searchParams.toString());
