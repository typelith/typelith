// WHATWG URL & URLSearchParams conformance against vendored WPT vectors (tests/wpt/url/).
import { existsSync, readFileSync } from "lith:fs";

interface UrlVector {
  input: string;
  base?: string | null;
  failure?: boolean;
  href?: string;
  origin?: string;
  protocol?: string;
  username?: string;
  password?: string;
  host?: string;
  hostname?: string;
  port?: string;
  pathname?: string;
  search?: string;
  hash?: string;
}

interface SetterExpected {
  href?: string;
  origin?: string;
  protocol?: string;
  username?: string;
  password?: string;
  host?: string;
  hostname?: string;
  port?: string;
  pathname?: string;
  search?: string;
  hash?: string;
}

interface SetterVector {
  comment?: string;
  href: string;
  new_value: string;
  expected: SetterExpected;
}

interface SettersFile {
  protocol: SetterVector[];
  username: SetterVector[];
  password: SetterVector[];
  host: SetterVector[];
  hostname: SetterVector[];
  port: SetterVector[];
  pathname: SetterVector[];
  search: SetterVector[];
  hash: SetterVector[];
  href: SetterVector[];
}

let digestLo = 0x811c9dc5;
function mixStr(s: string): void {
  let h = digestLo | 0;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  h ^= 0xff;
  h = Math.imul(h, 0x01000193);
  digestLo = h >>> 0;
}

function getProp(u: URL, prop: string): string {
  switch (prop) {
    case "href": return u.href;
    case "origin": return u.origin;
    case "protocol": return u.protocol;
    case "username": return u.username;
    case "password": return u.password;
    case "host": return u.host;
    case "hostname": return u.hostname;
    case "port": return u.port;
    case "pathname": return u.pathname;
    case "search": return u.search;
    case "hash": return u.hash;
    default: return "";
  }
}

function setProp(u: URL, prop: string, val: string): void {
  switch (prop) {
    case "protocol": u.protocol = val; break;
    case "username": u.username = val; break;
    case "password": u.password = val; break;
    case "host": u.host = val; break;
    case "hostname": u.hostname = val; break;
    case "port": u.port = val; break;
    case "pathname": u.pathname = val; break;
    case "search": u.search = val; break;
    case "hash": u.hash = val; break;
    case "href": u.href = val; break;
  }
}

const URL_PROPS: string[] = [
  "href", "protocol", "username", "password", "host", "hostname", "port", "pathname", "search", "hash",
];

function expectedProp(v: UrlVector | SetterExpected, prop: string): string | undefined {
  switch (prop) {
    case "href": return v.href;
    case "origin": return v.origin;
    case "protocol": return v.protocol;
    case "username": return v.username;
    case "password": return v.password;
    case "host": return v.host;
    case "hostname": return v.hostname;
    case "port": return v.port;
    case "pathname": return v.pathname;
    case "search": return v.search;
    case "hash": return v.hash;
    default: return undefined;
  }
}

function runUrlVectors(label: string, path: string): [number, number] {
  const raw = JSON.parse(readFileSync(path, "utf8")) as (string | UrlVector)[];
  let total = 0;
  let pass = 0;
  for (let i = 0; i < raw.length; i++) {
    const entry = raw[i];
    if (typeof entry === "string" || entry === undefined) continue;
    const idx = total;
    total++;
    const hasBase = entry.base !== null && entry.base !== undefined;
    const base = hasBase ? (entry.base as string) : undefined;
    const wantFail = entry.failure === true;

    let u: URL | null = null;
    let threwTypeError = false;
    let errMsg = "";
    try {
      u = hasBase ? new URL(entry.input, base) : new URL(entry.input);
    } catch (e) {
      if (e instanceof TypeError) threwTypeError = true;
      else errMsg = "non-TypeError thrown";
    }

    const canParse = hasBase ? URL.canParse(entry.input, base) : URL.canParse(entry.input);
    const parsed = hasBase ? URL.parse(entry.input, base) : URL.parse(entry.input);

    let ok = true;
    let diff = "";
    if (wantFail) {
      if (!threwTypeError) {
        ok = false;
        diff = u !== null ? "expected TypeError, got href=" + JSON.stringify(u.href) : errMsg;
      } else if (canParse) {
        ok = false;
        diff = "expected canParse=false";
      } else if (parsed !== null) {
        ok = false;
        diff = "expected URL.parse=null";
      }
      mixStr("FAIL");
    } else {
      if (u === null) {
        ok = false;
        diff = "unexpected failure (threwTypeError=" + threwTypeError + ")";
      } else if (!canParse) {
        ok = false;
        diff = "expected canParse=true";
      } else if (parsed === null || parsed.href !== u.href) {
        ok = false;
        diff = "URL.parse mismatch";
      } else {
        for (let k = 0; k < URL_PROPS.length; k++) {
          const prop = URL_PROPS[k]!;
          const want = expectedProp(entry, prop);
          const got = getProp(u, prop);
          if (want !== undefined && got !== want) {
            ok = false;
            diff = prop + ": got " + JSON.stringify(got) + " want " + JSON.stringify(want);
            break;
          }
        }
        if (ok && entry.origin !== undefined && u.origin !== entry.origin) {
          ok = false;
          diff = "origin: got " + JSON.stringify(u.origin) + " want " + JSON.stringify(entry.origin);
        }
        if (ok) {
          const sp1 = u.searchParams.toString();
          const sp2 = new URLSearchParams(u.search).toString();
          if (sp1 !== sp2) {
            ok = false;
            diff = "searchParams mismatch: " + JSON.stringify(sp1) + " vs " + JSON.stringify(sp2);
          }
          mixStr(u.href);
          mixStr(u.origin);
          mixStr(sp1);
        }
      }
    }

    if (ok) {
      pass++;
    } else {
      console.log("FAIL [" + label + "#" + idx + "] input=" + JSON.stringify(entry.input) + " base=" + JSON.stringify(entry.base ?? null) + " -> " + diff);
    }
  }
  console.log(label + ": " + pass + "/" + total + " (fail=" + (total - pass) + ")");
  return [pass, total];
}

const SETTER_CHECK_PROPS: string[] = [
  "href", "origin", "protocol", "username", "password", "host", "hostname", "port", "pathname", "search", "hash",
];

function runSetterGroup(prop: string, vectors: SetterVector[]): [number, number] {
  let pass = 0;
  const total = vectors.length;
  for (let i = 0; i < total; i++) {
    const t = vectors[i]!;
    let ok = true;
    let diff = "";
    let u: URL | null = null;
    try {
      u = new URL(t.href);
    } catch (_e) {
      ok = false;
      diff = "initial URL failed to parse: " + JSON.stringify(t.href);
    }
    if (u !== null) {
      try {
        setProp(u, prop, t.new_value);
      } catch (_e) {
        // href setter may throw TypeError on invalid input
      }
      for (let k = 0; k < SETTER_CHECK_PROPS.length; k++) {
        const key = SETTER_CHECK_PROPS[k]!;
        const want = expectedProp(t.expected, key);
        if (want !== undefined) {
          const got = getProp(u, key);
          if (got !== want) {
            ok = false;
            diff = key + ": got " + JSON.stringify(got) + " want " + JSON.stringify(want);
            break;
          }
        }
      }
      mixStr(u.href);
    }
    if (ok) {
      pass++;
    } else {
      console.log("FAIL [setter." + prop + "#" + i + "] href=" + JSON.stringify(t.href) + " val=" + JSON.stringify(t.new_value) + " -> " + diff);
    }
  }
  console.log("  setter." + prop + ": " + pass + "/" + total + " (fail=" + (total - pass) + ")");
  return [pass, total];
}

function runSetters(path: string): [number, number] {
  const data = JSON.parse(readFileSync(path, "utf8")) as SettersFile;
  const groups: [string, SetterVector[]][] = [
    ["protocol", data.protocol],
    ["username", data.username],
    ["password", data.password],
    ["host", data.host],
    ["hostname", data.hostname],
    ["port", data.port],
    ["pathname", data.pathname],
    ["search", data.search],
    ["hash", data.hash],
    ["href", data.href],
  ];
  let pass = 0;
  let total = 0;
  for (let i = 0; i < groups.length; i++) {
    const g = groups[i]!;
    const [p, t] = runSetterGroup(g[0], g[1]);
    pass += p;
    total += t;
  }
  console.log("setters: " + pass + "/" + total + " (fail=" + (total - pass) + ")");
  return [pass, total];
}

function runSearchParams(): [number, number] {
  let pass = 0;
  let total = 0;
  const check = (name: string, got: unknown, want: unknown): void => {
    total++;
    if (got === want) {
      pass++;
      mixStr(String(got));
    } else {
      console.log("FAIL [searchparams:" + name + "] got=" + JSON.stringify(got) + " want=" + JSON.stringify(want));
    }
  };

  // Stringifier basics (WPT urlsearchparams-stringifier.any.js)
  {
    const p = new URLSearchParams();
    p.append("a", "b c");
    check("space-val", p.toString(), "a=b+c");
    p.delete("a");
    p.append("a b", "c");
    check("space-name", p.toString(), "a+b=c");
  }
  {
    const p = new URLSearchParams();
    p.append("a", "");
    p.append("a", "");
    p.append("", "b");
    p.append("", "");
    check("empty-nv", p.toString(), "a=&a=&=b&=");
  }
  {
    const p = new URLSearchParams();
    p.append("a", "b+c");
    p.append("a+b", "c");
    p.append("=", "&");
    p.append("*-._", "~!'()");
    check("encode-special", p.toString(), "a=b%2Bc&a%2Bb=c&%3D=%26&*-._=%7E%21%27%28%29");
  }
  {
    const p = new URLSearchParams("?a=b+c&d=%20%2B&e=%E4%B8%AD&f=%zz&g=%C0%AF");
    check("parse-plus", p.get("a"), "b c");
    check("parse-pct", p.get("d"), " +");
    check("parse-utf8", p.get("e"), "中");
    check("parse-bad-hex", p.get("f"), "%zz");
    check("parse-bad-utf8", p.get("g"), "\uFFFD\uFFFD");
    check("parse-size", p.size, 5);
  }
  // Lone surrogates replaced by U+FFFD (USVString)
  {
    const p = new URLSearchParams([["a\uD800b", "c\uDFFFd"]]);
    check("usv-name", p.get("a\uFFFDb"), "c\uFFFDd");
    check("usv-str", p.toString(), "a%EF%BF%BDb=c%EF%BF%BDd");
  }
  // Constructor forms & error cases
  {
    check("ctor-empty", new URLSearchParams().toString(), "");
    check("ctor-undef", new URLSearchParams(undefined).toString(), "");
    check("ctor-qmark", new URLSearchParams("?").toString(), "");
    check("ctor-double-q", new URLSearchParams("??a=1").toString(), "%3Fa=1");
    check("ctor-copy", new URLSearchParams(new URLSearchParams("a=1&b=2")).toString(), "a=1&b=2");
    check("ctor-record", new URLSearchParams({ a: "1", b: "2" }).toString(), "a=1&b=2");
    check("ctor-tuples", new URLSearchParams([["a", "1"], ["a", "2"]]).toString(), "a=1&a=2");
    let badTuple = false;
    try {
      new URLSearchParams([["only-one"]] as unknown as [string, string][]);
    } catch (e) {
      badTuple = e instanceof TypeError;
    }
    check("ctor-bad-tuple", badTuple, true);
  }
  // Two-argument delete & has, undefined second arg
  {
    const p = new URLSearchParams("a=b&a=c&b=c&b=d");
    check("has-1", p.has("a"), true);
    check("has-2-hit", p.has("a", "c"), true);
    check("has-2-miss", p.has("a", "d"), false);
    check("has-2-undef", p.has("a", undefined), true);
    p.delete("b", "c");
    p.delete("a", undefined);
    check("del-2", p.toString(), "b=d");
  }
  // Sort: UTF-16 code unit order (astral 🌈 U+1F308 is D83C DF08 < ﬃ U+FB03) & stability
  {
    const p = new URLSearchParams("\uFB03&\uD83C\uDF08");
    p.sort();
    const keys: string[] = [];
    for (const [k] of p) keys.push(k);
    check("sort-utf16", keys.join(","), "\uD83C\uDF08,\uFB03");
  }
  {
    const p = new URLSearchParams("z=z&a=a&z=y&a=b&z=x&a=c");
    p.sort();
    check("sort-stable", p.toString(), "a=a&a=b&a=c&z=z&z=y&z=x");
  }
  // Live URL <-> URLSearchParams sync & opaque path trailing spaces
  {
    const u = new URL("http://example.org/file??a=b&c=d");
    check("live-double-q-search", u.search, "??a=b&c=d");
    check("live-double-q-sp", u.searchParams.toString(), "%3Fa=b&c=d");
    u.href = "http://example.org/file??a=b";
    check("live-href-sync", u.searchParams.toString(), "%3Fa=b");
    u.searchParams.set("?a", "updated");
    check("live-set-back", u.search, "?%3Fa=updated");
  }
  {
    const u1 = new URL("http://example.com/?");
    u1.searchParams.sort();
    check("sort-empty-clears-q", u1.href, "http://example.com/");
    const u2 = new URL("http://example.com/?");
    u2.searchParams.delete("nonexistent");
    check("del-nonexistent-clears-q", u2.href, "http://example.com/");
  }
  {
    const u = new URL("data:space    ?test");
    check("opaque-sp-has", u.searchParams.has("test"), true);
    u.searchParams.delete("test");
    check("opaque-sp-del-path", u.pathname, "space   %20");
    check("opaque-sp-del-href", u.href, "data:space   %20");
  }
  {
    const u = new URL("data:space    ?test#test");
    u.searchParams.delete("test");
    check("opaque-sp-frag-path", u.pathname, "space   %20");
    check("opaque-sp-frag-href", u.href, "data:space   %20#test");
  }
  {
    // URLSearchParams delete/set/append updating query on URL with trailing spaces in opaque path
    const u = new URL("data:space    #frag");
    u.hash = "";
    check("opaque-hash-clear", u.href, "data:space   %20");
  }

  console.log("searchparams: " + pass + "/" + total + " (fail=" + (total - pass) + ")");
  return [pass, total];
}

const WPT_DIR = existsSync("tests/wpt/url/urltestdata.json") ? "tests/wpt/url" : "tests/wpt/url";
const [p1, t1] = runUrlVectors("urltestdata", WPT_DIR + "/urltestdata.json");
const [p2, t2] = runUrlVectors("urltestdata-js-only", WPT_DIR + "/urltestdata-javascript-only.json");
const [p3, t3] = runSetters(WPT_DIR + "/setters_tests.json");
const [p4, t4] = runSearchParams();
const allPass = p1 + p2 + p3 + p4;
const allTotal = t1 + t2 + t3 + t4;
console.log("total: " + allPass + "/" + allTotal + " (fail=" + (allTotal - allPass) + ")");
console.log("digest: " + digestLo.toString(16));
