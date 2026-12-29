// URL parsing and serialization: special / non-special schemes, relative resolution, file:, IPv4 / IPv6, percent encoding, dot segments, failures
const cases: [string, string | undefined][] = [
  ["https://user:pa ss@Example.COM:443/a/./b/../c?x=1 2&y=é#frag ment", undefined],
  ["http://example.com:8080/path?q", undefined],
  ["HTTP://EXAMPLE.com/%7Efoo/%2e%2E/bar", undefined],
  ["../d/e?f#g", "http://a/b/c/d;p?q"],
  ["//other.host/x", "https://a/b"],
  ["?only", "http://a/b/c?d#e"],
  ["#h", "http://a/b/c?d#e"],
  ["", "http://a/b/c?d#e"],
  ["/abs", "http://a/b/c"],
  ["g/", "http://a/b/c/d;p?q"],
  ["../../../g", "http://a/b/c/d;p?q"],
  ["file:///C:/x/../y", undefined],
  ["file://localhost/etc/passwd", undefined],
  ["file://host/share/f", undefined],
  ["/tmp/x.txt", "file:///home/u/"],
  ["fonts/a.woff2", "file:///app/src/main.ts"],
  ["http://0x7f.1/", undefined],
  ["http://192.168.0.257/", undefined],
  ["http://1.2.3/", undefined],
  ["http://[::1]:3000/", undefined],
  ["http://[2001:db8:0:0:1:0:0:1]/", undefined],
  ["http://[::ffff:192.168.1.1]/", undefined],
  ["http://[1:0:0:2:0:0:0:3]/", undefined],
  ["mailto:someone@example.com?subject=hi there", undefined],
  ["data:text/plain,hello world", undefined],
  ["foo://host/p a t h?q'r#s", undefined],
  ["foo:/p/../q", undefined],
  ["foo://[::1]:9/x", undefined],
  ["blob:https://example.org/uuid", undefined],
  ["blob:foo:bar", undefined],
  ["ws://h:80/", undefined],
  ["wss://h:443/", undefined],
  ["ftp://h:21/", undefined],
  ["  \t http://a/\nb\t  ", undefined],
  ["http:\\\\a\\b\\c", undefined],
  ["http:a/b", undefined],
  ["http:a/b", "http://x/y"],
  ["https://a/😀/中文?中=文#😀", undefined],
  ["http://a/%zz%41", undefined],
  ["javascript:alert(1)", undefined],
  ["relative", undefined],
  ["http://", undefined],
  ["http://a:99999/", undefined],
  ["http://a:/", undefined],
  ["http://a b/", undefined],
  ["http://[1::2::3]/", undefined],
  ["https://@a/", undefined],
  ["https://u@a/", undefined],
  ["non-spec:/.//p", undefined],
  ["http://a/b?c#d", "not a url"],
  ["http://EX%41MPLE.com/", undefined],
  ["http://a/b/c/./../../g", undefined],
  ["http://a/.%2E/x", undefined],
  ["sc://ñ/", undefined],
  ["urn:isbn:0451450523", undefined],
];
for (const [input, base] of cases) {
  let u: URL;
  try {
    u = base === undefined ? new URL(input) : new URL(input, base);
  } catch (e) {
    console.log(JSON.stringify(input), "->", e instanceof TypeError ? "TypeError" : "other", URL.canParse(input, base));
    continue;
  }
  console.log(JSON.stringify(input), "->", u.href, URL.canParse(input, base));
  console.log("  ", [u.protocol, u.username, u.password, u.host, u.hostname, u.port, u.pathname, u.search, u.hash, u.origin].join(" | "));
}
console.log(URL.parse("x", "http://a/")?.href, URL.parse("x"));
const j = new URL("https://a.b/c");
console.log(JSON.stringify({ u: j.toJSON() }), j.toString(), `${j}`);
const rel = new URL("x", new URL("http://h/a/b"));
console.log(rel.href);
