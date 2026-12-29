// Typed lith:serde differential fixtures: unescaped lone-surrogate keys, Record<string, T>,
// unknown, literal/primitive/array/discriminated union encode, and SerdeError shapes.
import { json, cbor, decode, encode, safeDecode, codec, SerdeError } from "lith:serde";

// 1. Unescaped and escaped lone-surrogate keys
interface SurrRow {
  "\ud800": number;
  "\udc00": number;
  "😀": number;
}
const s1 = decode<SurrRow>(json, '{"\ud800":1,"\udc00":2,"' + "\ud83d" + "\ude00" + '":3}');
console.log("surr-lit:", s1["\ud800"], s1["\udc00"], s1["😀"], encode<SurrRow>(json, s1));
const s2 = decode<SurrRow>(json, '{"\\ud800":4,"\\udc00":5,"\\ud83d\\ude00":6}');
console.log("surr-esc:", s2["\ud800"], s2["\udc00"], s2["😀"]);

// 2. Record<string, T> (including unknownFields: "ignore" and nested standard types) + unknown
const rec: Record<string, number> = { b: 2, a: 1, "10": 10, "2": 20 };
console.log("rec-default:", encode<Record<string, number>>(json, rec));
console.log("rec-ignore:", encode<Record<string, number>>(json, rec, { unknownFields: "ignore" }));
const urls: Record<string, URL> = { home: new URL("https://example.org/") };
const urlsJson = encode<Record<string, URL>>(json, urls);
console.log("rec-url:", urlsJson, decode<Record<string, URL>>(json, urlsJson)["home"]!.href);

interface WithDyn {
  tag: string;
  dyn: unknown;
  dict: Record<string, number>;
}
const wd: WithDyn = { tag: "ok", dyn: { a: [1, true, null, "x"] }, dict: { z: 9, "0": 1 } };
const wdJson = encode<WithDyn>(json, wd);
console.log("dyn-rt:", wdJson, encode<WithDyn>(json, decode<WithDyn>(json, wdJson)) === wdJson);

// 3. Literal, primitive, array, nullable, and discriminated unions on encode & decode
type Mode = "fast" | "safe";
type PrimUnion = string | number | boolean | null;
type ArrUnion = number[] | string[];
type Disc = { kind: "a"; x: number } | { kind: "b"; y: string };
interface UnionHolder {
  mode: Mode;
  prim: PrimUnion;
  arr: ArrUnion;
  disc: Disc;
  optUrl: URL | null;
}
const uc = codec<UnionHolder>(json);
const u1: UnionHolder = { mode: "fast", prim: 42, arr: [1, 2], disc: { kind: "a", x: 7 }, optUrl: new URL("https://a.test/") };
const u2: UnionHolder = { mode: "safe", prim: "hi", arr: ["x", "y"], disc: { kind: "b", y: "ok" }, optUrl: null };
const u3: UnionHolder = { mode: "fast", prim: null, arr: [], disc: { kind: "a", x: 0 }, optUrl: null };
for (const u of [u1, u2, u3]) {
  const enc = uc.encode(u);
  console.log("union-rt:", enc, uc.encode(uc.decode(enc)) === enc);
}
console.log("union-cbor:", decode<PrimUnion>(cbor, encode<PrimUnion>(cbor, "hello")), decode<ArrUnion>(cbor, encode<ArrUnion>(cbor, [3, 4])).join(","));

// 4. All 5 renameAll conventions round-trip
interface Naming {
  userName: string;
  httpURL: string;
  v2ApiKey: number;
}
const sample: Naming = { userName: "a", httpURL: "b", v2ApiKey: 3 };
console.log("snake:", encode<Naming>(json, sample, { renameAll: "snake_case" }));
console.log("kebab:", encode<Naming>(json, sample, { renameAll: "kebab-case" }));
console.log("camel:", encode<Naming>(json, sample, { renameAll: "camelCase" }));
console.log("pascal:", encode<Naming>(json, sample, { renameAll: "PascalCase" }));
console.log("screaming:", encode<Naming>(json, sample, { renameAll: "SCREAMING_SNAKE_CASE" }));

// 5. decode & safeDecode SerdeError shapes (clean expected, $.nums[1] path, syntax/utf8/url/bigint/base64)
function showErr(label: string, r: { readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly error: SerdeError }): void {
  if (r.ok) console.log(label, "OK");
  else console.log(label, r.error instanceof SerdeError, r.error.name, r.error.path, r.error.expected);
}
try {
  decode<number>(json, '"bad"');
} catch (e) {
  console.log("decode-type:", e instanceof SerdeError, (e as SerdeError).path, (e as SerdeError).expected);
}
try {
  decode<number>(json, "{bad");
} catch (e) {
  console.log("decode-syntax:", e instanceof SerdeError, (e as SerdeError).path);
}
showErr("safe-field:", safeDecode<{ a: number }>(json, '{"a":"bad"}'));
showErr("safe-f64arr-field:", safeDecode<{ nums: number[] }>(json, '{"nums":[1,"bad"]}'));
showErr("safe-f64arr-root:", safeDecode<number[]>(json, '[1,2,"bad"]'));
showErr("safe-bad-utf8:", safeDecode<number>(json, new Uint8Array([0xff, 0xfe])));
showErr("safe-bad-url:", safeDecode<{ site: URL }>(json, '{"site":"not a url"}'));
showErr("safe-bad-bigint:", safeDecode<{ n: bigint }>(json, '{"n":"abc"}'));
showErr("safe-bad-b64:", safeDecode<{ b: Uint8Array }>(json, '{"b":"***"}'));
showErr("safe-deny:", safeDecode<{ a: number }>(json, '{"a":1,"extra":2}', { unknownFields: "deny" }));
