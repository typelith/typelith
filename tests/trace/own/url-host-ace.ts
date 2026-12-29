// "xn--" ACE labels in pure ASCII hosts. Node 26 (ada) only lowercases pure ASCII labels and keeps them as they are (including invalid / unassigned Punycode)
// without TypeError; WPT urltestdata also requires `https://xn--/` to be valid. Only hosts with non-ASCII go through UTS #46 ToASCII.
const hosts = [
  "xn--", "xn---", "xn--a", "xn--ls8h", "XN--LS8H", "Xn--Ls8H", "xn--999999999999", "xn--0", "xn--abc-",
  "xn--zca", "xn--9ca", "xn--pokxncvks", "xn--a-ecp.ru", "a.xn--", "xn--a.b", "xn--a.xn--b", "ok.xn--ls8h.com",
  "a.XN--a.b", "xn--ls8h.XN--", "a.b.c.XN--pokxncvks", "10.0.0.xn--pokxncvks", "example.com", "EXAMPLE.com",
  "xn--é", "é.xn--", "xn--a.é", "bücher.de", "xn--bcher-kva.de",
];
for (const h of hosts) {
  for (const scheme of ["http", "file"]) {
    const input = scheme + "://" + h + "/p";
    try {
      const u = new URL(input);
      console.log(JSON.stringify(input), "->", u.href, u.host, u.hostname, URL.canParse(input));
    } catch (e) {
      console.log(JSON.stringify(input), "->", e instanceof TypeError ? "TypeError" : "other", URL.canParse(input));
    }
  }
}
