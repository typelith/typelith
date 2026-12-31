import { codec, decode, safeDecode, encode, json, json5, cbor, toml, yaml, dotenv, SerdeError, type SafeResult } from "lith:serde";
import type { i32, u32, f32, i64, u64 } from "lith:scalar";

function show(e: SerdeError): void {
  console.log(e instanceof SerdeError, e.name, e.path, e.expected, e.offset, e.message);
}
function bad(r: SafeResult<unknown>): void {
  if (r.ok) throw new Error("unexpected success");
  show(r.error);
}
function rejected(f: () => string): void {
  try { f(); }
  catch (e) { if (e instanceof SerdeError) { show(e); return; } throw e; }
  throw new Error("unexpected success");
}

interface Tree { label: string; children: Tree[] }
const tree = codec<Tree>(json);
console.log(tree.encode(tree.decode('{"label":"根","children":[{"children":[],"label":"子"}]}')));

interface Data {
  list: [boolean, string, null]; site: URL; big: bigint; bytes: Uint8Array;
  ids: Set<number>; flags: Map<"p" | "q", boolean>; when: Temporal.PlainDate;
}
const data = codec<Data>(json);
const item = data.decode('{"list":[true,"hi",null],"site":"https://example.org","big":"+12345678901234567890","bytes":"AQID","ids":[2,1,2],"flags":{"q":false},"when":"2026-03-04"}');
console.log(data.encode(item));
console.log(item.ids.size, item.flags.get("q"), item.bytes[1], item.site.href, String(item.big));

type Event = { eventType: "a"; itemCount: number; tags: string[] } | { eventType: "b"; itemCount: number; tags: string[] };
const events = codec<Event>(json, {
  renameAll: "snake_case", rename: { eventType: "op" }, unknownFields: "preserve", defaults: { tags: ["x"] },
  with: { itemCount: { fromWire: (s: string): number => Number(s) + 1, toWire: (n: number): string => String(n - 1) } },
});
const first = events.decode('{"item_count":"4","op":"b","extra":{"a":[1,null]}}');
first.tags.push("y");
console.log(first.itemCount, events.encode(first));
console.log(events.encode(events.decode('{"op":"a","item_count":"5"}')));
bad(events.safeDecode('{"op":"c"}'));
bad(events.safeDecode('{"op":"a","item_count":5}'));

class Shift {
  reader(text: string) { return json.reader(String(Number(text) + 1)); }
}
let calls = 0;
function make(): Shift { calls++; return new Shift(); }
const shifted = codec<number, string>(make());
console.log(shifted.decode("5"), shifted.decode("6"), calls);
let reads = 0;
const changing = { get eventType(): "a" { reads++; return "a"; }, itemCount: 2, tags: [] as string[] };
console.log(encode<Event>(json, changing), reads);

interface Row { firstName: string; missing: number | undefined; opt?: boolean; hidden?: string }
const row = codec<Row>(json, { renameAll: "kebab-case", skip: ["hidden"], unknownFields: "ignore" });
const value = row.decode('{"first-name":"one","hidden":0,"other":42,"first-name":"two"}');
console.log(Object.keys(value).join(","), "missing" in value, "opt" in value, row.encode(value));
bad(row.safeDecode('{"first-name":0,"first-name":"ok"}'));
console.log(encode<{ firstName: string }>(json, { firstName: "a" }, { renameAll: "PascalCase" }));
console.log(encode<{ firstName: string }>(json, { firstName: "b" }, { renameAll: "SCREAMING_SNAKE_CASE" }));
console.log(decode<{ first_name: string }>(json, '{"firstName":"c"}', { renameAll: "camelCase" }).first_name);

interface Open { id: number; [key: string]: number | undefined }
const open = codec<Open>(json);
console.log(open.encode(open.decode('{"z":2,"id":1}')), open.encode({ id: 1, gone: undefined }));
console.log(encode<Record<string, number>>(json, decode<Record<string, number>>(json, '{"b":4,"a":3}')));
console.log(encode<unknown>(json, decode<unknown>(json, '{"__proto__":{"a":1},"x":[false,null]}')));
const arrays = codec<string[] | number[]>(json);
console.log(arrays.encode(arrays.decode('[1,2]')), arrays.encode([]));
console.log(encode<number | string | null>(json, null), decode<"left" | "right">(json, '"right"'));
console.log(encode<bigint | null>(json, decode<bigint | null>(json, "null")));
console.log(decode<{ a: number }>(json5, "{a:1,}").a, decode<{ a: number }>(yaml, "a: 2").a,
  decode<{ a: number }>(dotenv, "a=3").a, decode<{ a: number }>(toml, "a = 4").a,
  decode<number>(cbor, encode<number>(cbor, 5)));

bad(safeDecode<{ z: string; a: number }>(json, '{}'));
bad(safeDecode<{ a: { n: boolean }[] }>(json, '{"a":[{"n":0}]}'));
bad(safeDecode<{ a: number[] }>(json, '{"a":[1,false]}'));
bad(safeDecode<[string, number]>(json, '["a"]'));
bad(safeDecode<[string]>(json, '["a",0]'));
bad(safeDecode<{ a: string }>(json, '{"x":1}', { unknownFields: "deny" }));
bad(safeDecode<"ok">(json, '"bad"'));
bad(safeDecode<"x" | "y">(json, '"z"'));
bad(safeDecode<URL>(json, '"bad"'));
bad(safeDecode<Uint8Array>(json, '"!"'));
bad(safeDecode<bigint>(json, '"0x10"'));
bad(safeDecode<Map<"x", number>>(json, '{"y":1}'));
bad(safeDecode<number>(json, '{'));
bad(safeDecode<number>(json, '1 x'));
bad(safeDecode<number>(json, '[1,]'));
bad(safeDecode<number>(json, '["😀",\r\n 1e]'));
bad(safeDecode<number>(json, '"\\u00zz"'));
bad(safeDecode<number>(json, 'nul'));
bad(safeDecode<{ x: number }>(json, '{"y":[],"x":"bad"}'));
bad(safeDecode<{ itemCount: number }>(json, '{"itemCount":1}', { renameAll: "snake_case" }));
bad(safeDecode<number>(json, new Uint8Array([255])));
bad(safeDecode<{ a: number }>(json, '{"a":"bad"}', { with: { a: { fromWire: (_: string): number => { throw "invalid"; } } } }));
const kept = decode<{ itemCount: number }>(json, '{"itemCount":1,"item_count":2}');
rejected(() => encode<{ itemCount: number }>(json, kept, { renameAll: "snake_case" }));
rejected(() => encode<number | undefined>(json, undefined));
rejected(() => encode<("a" | 1)[]>(json, ["z"] as unknown as ("a" | 1)[]));
rejected(() => encode<Event>(json, { eventType: "other" } as unknown as Event));

interface Wire { a: i32; b: u32; c: f32; d: i64; e: u64; n: number; big: bigint }
const wire = codec<Wire>(json);
const wide = wire.decode('{"a":-2147483648,"b":4294967295,"c":0.1,"d":-9,"e":"18446744073709551615","n":1.5,"big":"7"}');
console.log(wide.c === Math.fround(0.1), wire.encode(wide));
const packed = encode<Wire>(cbor, wide);
console.log(wire.encode(decode<Wire>(cbor, packed)), decode<{ n: number }>(cbor, encode<{ n: number }>(cbor, { n: 3 })).n);
bad(safeDecode<{ a: i32 }>(json, '{"a":2147483648}'));
bad(safeDecode<{ a: i32 }>(json, '{"a":1.5}'));
bad(safeDecode<{ b: u32 }>(json, '{"b":-1}'));
bad(safeDecode<{ c: f32 }>(json, '{"c":1e300}'));
bad(safeDecode<{ d: i64 }>(json, '{"d":"9223372036854775808"}'));
bad(safeDecode<{ e: u64 }>(json, '{"e":-1}'));
bad(safeDecode<{ e: u64 }>(json, '{"e":1e20}'));
console.log(encode<(u32 | null)[]>(json, [1 as u32, null]), decode<i64 | null>(json, "null"), String(decode<i64 | null>(json, "5")));
rejected(() => encode<u64>(json, -1n as u64));

const loop: Record<string, unknown> = { a: 1 };
loop["self"] = [loop];
rejected(() => encode<unknown>(json, loop));
const twice = [1];
console.log(encode<unknown>(json, { x: twice, y: twice, gone: undefined, list: [undefined, 2n] }));
