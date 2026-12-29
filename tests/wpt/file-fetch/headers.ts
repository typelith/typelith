const headers = new Headers();
headers.append("set-cookie", "foo=bar");
headers.append("Set-Cookie", "fizz=buzz; domain=example.com");
console.log(headers.getSetCookie().join("|"), headers.get("set-cookie"));
headers.set("SET-cookie", "single");
console.log(headers.getSetCookie().join("|"));
for (const value of ["\t spaced \t", "\u00ff", "\u0100", "\u0000", "a\rb", "a\nb"]) {
  try {
    headers.set("x", value);
    console.log(JSON.stringify(headers.get("x")));
  } catch (e) { console.log(e instanceof TypeError); }
}
