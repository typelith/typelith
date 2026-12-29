// crypto (getRandomValues, randomUUID, subtle.digest), atob / btoa, performance.now. Random values are not printed, only their shape.
const u8 = new Uint8Array(64);
const same = crypto.getRandomValues(u8);
console.log(same === u8, u8.length);
let nonzero = 0;
for (let i = 0; i < u8.length; i++) if (u8[i] !== 0) nonzero++;
console.log("mostly nonzero", nonzero > 40);
const u32 = crypto.getRandomValues(new Uint32Array(8));
console.log(u32.length, u32.every((x) => x >= 0 && x <= 0xffffffff));
const i16 = crypto.getRandomValues(new Int16Array(3));
console.log(i16.length, i16.every((x) => x >= -32768 && x <= 32767));
console.log(crypto.getRandomValues(new Uint8Array(0)).length);
try {
  crypto.getRandomValues(new Uint8Array(65537));
} catch (e) {
  console.log("too big:", (e as DOMException).name);
}
console.log(crypto.getRandomValues(new Uint8Array(65536)).length);

const ids = new Set<string>();
for (let i = 0; i < 50; i++) {
  const id = crypto.randomUUID();
  ids.add(id);
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id)) console.log("bad uuid", id);
}
console.log("unique uuids", ids.size);

function hex(b: ArrayBuffer): string {
  const v = new Uint8Array(b);
  let s = "";
  for (let i = 0; i < v.length; i++) s += (v[i]! < 16 ? "0" : "") + v[i]!.toString(16);
  return s;
}

async function digests(): Promise<void> {
  const enc = new TextEncoder();
  const inputs = ["", "abc", "abcdbcdecdefdefgefghfghighijhijkijkljklmjklmnklmnolmnopmnopqnopq", "中文 😀", "a".repeat(55), "b".repeat(56), "c".repeat(64), "d".repeat(1000)];
  for (const s of inputs) {
    const data = enc.encode(s);
    console.log(s.length, hex(await crypto.subtle.digest("SHA-256", data)));
    console.log(s.length, hex(await crypto.subtle.digest({ name: "sha-1" }, data)));
    console.log(s.length, hex(await crypto.subtle.digest("SHA-384", data)));
    console.log(s.length, hex(await crypto.subtle.digest({ name: "sha-512" }, data)));
  }
  console.log(hex(await crypto.subtle.digest("SHA-256", enc.encode("buffer").buffer)));
  const verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
  const challenge = btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(verifier)))))
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  console.log("pkce", challenge);
  try {
    await crypto.subtle.digest("MD5", data0());
  } catch (e) {
    console.log("md5:", (e as DOMException).name);
  }
}
function data0(): Uint8Array {
  return new Uint8Array(1);
}

console.log(btoa(""), btoa("f"), btoa("fo"), btoa("foo"), btoa("foob"), btoa("fooba"), btoa("foobar"));
console.log(btoa("ÿþ\u0000\u0080"));
console.log(atob("Zm9vYmFy"), atob("Zm9vYg=="), atob("Zm9vYg"), atob(" Zm 9v\nYmE= "), JSON.stringify(atob("")));
console.log(atob("/+7d").split("").map((c) => c.charCodeAt(0)).join(","));
for (const bad of ["Zm9vY", "Zm9vYg=", "Zm9v!mFy", "=Zm9v", "Zm9vYg==="]) {
  try {
    console.log("decoded", JSON.stringify(atob(bad)));
  } catch (e) {
    console.log("atob error:", (e as DOMException).name);
  }
}
try {
  btoa("中");
} catch (e) {
  console.log("btoa error:", (e as DOMException).name);
}
const t0 = performance.now();
let x = 0;
for (let i = 0; i < 100000; i++) x += i;
const t1 = performance.now();
console.log(typeof t0, t1 >= t0, x);
digests();
