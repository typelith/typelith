// noble (hashes, ciphers, curves modular arithmetic): upstream algorithm sources are the code under test, compiled by us
// and fed the vectors that ship with them. Upstream test files and runners are not used.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";

/** Source changes that the subset needs. Each one names its file and how many places it has to hit. */
const rewrites = [];

function patch(file, text) {
  for (const r of rewrites.filter(r => r.file === file)) {
    let hits = 0;
    text = text.replace(r.from, (...m) => { hits++; return typeof r.to === "function" ? r.to(...m) : r.to; });
    if (hits !== r.hits) throw Error(`rewrite of ${file} hit ${hits} places, expected ${r.hits}: ${r.from}`);
  }
  return text;
}

/** The sources reachable from `entries` ("hashes/sha2.ts"), rewritten. */
function sources(dir, entries) {
  const files = {}, queue = [...entries];
  while (queue.length) {
    const name = queue.pop();
    if (files[name] !== undefined) continue;
    const [pkg, ...rest] = name.split("/");
    const text = patch(name, readFileSync(join(dir, pkg, "src", ...rest), "utf8"));
    files[name] = text;
    for (const m of text.matchAll(/^(?:import|export)\b[^;]*?\bfrom\s+'(\.[^']+)'/gms)) queue.push(posix.join(dirname(name), m[1]));
  }
  return files;
}

// Every driver reads rows of tab separated fields, prints the row count and then one line per row.
const head = `import { readFileSync } from "lith:fs";
import { env } from "lith:process";
const rows: string[] = readFileSync(env["LITH_EXT_INPUT"] ?? "", "utf8").split("\\n");
function unhex(s: string): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(s.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(s.slice(i * 2, i * 2 + 2), 16);
  return out;
}
function hex(b: Uint8Array): string {
  let s = "";
  for (let i = 0; i < b.length; i++) s += (b[i] ?? 0).toString(16).padStart(2, "0");
  return s;
}
`;
const loop = `let checks = 0;
for (let i = 0; i < rows.length; i++) {
  const f: string[] = (rows[i] ?? "").split("\\t");
  try {
    console.log(i + " " + run(f));
  } catch (e) {
    console.log(i + " threw " + (e instanceof Error ? e.name + ": " + e.message : String(e)));
  }
  checks++;
}
console.log("checks " + checks);
`;

const drivers = {
  // alg, message, chunk size of update(), output bytes
  sha2: { uses: ["hashes/sha2.ts"], body: `import { _SHA224, _SHA256, _SHA384, _SHA512, _SHA512_224, _SHA512_256 } from "./hashes/sha2.ts";
interface Sink { update(data: Uint8Array): unknown; digest(): Uint8Array }
function make(alg: string): Sink {
  switch (alg) {
    case "224": return new _SHA224();
    case "256": return new _SHA256();
    case "384": return new _SHA384();
    case "512": return new _SHA512();
    case "512_224": return new _SHA512_224();
    default: return new _SHA512_256();
  }
}
${head}function run(f: string[]): string {
  const h = make(f[0] ?? "");
  const msg = unhex(f[1] ?? "");
  const chunk = Number(f[2]);
  for (let at = 0; at < msg.length; at += chunk) h.update(msg.subarray(at, at + chunk));
  return hex(h.digest());
}
${loop}` },
  // block bytes, suffix, output bytes, xof flag, message
  sha3: { uses: ["hashes/sha3.ts"], body: `import { Keccak } from "./hashes/sha3.ts";
${head}function run(f: string[]): string {
  const out = Number(f[2]);
  const xof = f[3] === "1";
  const h = new Keccak(Number(f[0]), Number(f[1]), out, xof);
  h.update(unhex(f[4] ?? ""));
  return hex(xof ? h.xof(out) : h.digest());
}
${loop}` },
  // alg, message, key, output bytes, context
  blake: { uses: ["hashes/blake2.ts", "hashes/blake3.ts"], body: `import { _BLAKE2b, _BLAKE2s } from "./hashes/blake2.ts";
import { _BLAKE3 } from "./hashes/blake3.ts";
${head}function run(f: string[]): string {
  const msg = unhex(f[1] ?? "");
  const key = unhex(f[2] ?? "");
  const dkLen = Number(f[3]);
  if (f[0] === "blake2b") return hex((key.length ? new _BLAKE2b({ key, dkLen }) : new _BLAKE2b({ dkLen })).update(msg).digest());
  if (f[0] === "blake2s") return hex((key.length ? new _BLAKE2s({ key, dkLen }) : new _BLAKE2s({ dkLen })).update(msg).digest());
  const context = unhex(f[4] ?? "");
  const h = context.length ? new _BLAKE3({ context, dkLen }) : key.length ? new _BLAKE3({ key, dkLen }) : new _BLAKE3({ dkLen });
  return hex(h.update(msg).digest());
}
${loop}` },
  // mode, key, iv or nonce, aad, data
  cipher: { uses: ["ciphers/aes.ts", "ciphers/chacha.ts", "ciphers/salsa.ts", "ciphers/_poly1305.ts", "hashes/sha2.ts"], body: `import { cbc, ctr, ecb, gcmsiv } from "./ciphers/aes.ts";
import { chacha20orig, chacha20poly1305, xchacha20poly1305 } from "./ciphers/chacha.ts";
import { salsa20, xsalsa20poly1305 } from "./ciphers/salsa.ts";
import { Poly1305 } from "./ciphers/_poly1305.ts";
import { _SHA512 } from "./hashes/sha2.ts";
${head}function run(f: string[]): string {
  const mode = f[0] ?? "";
  const key = unhex(f[1] ?? "");
  const iv = unhex(f[2] ?? "");
  const aad = unhex(f[3] ?? "");
  switch (mode) {
    case "ecb": return hex(ecb(key, { disablePadding: true }).encrypt(unhex(f[4] ?? "")));
    case "cbc": return hex(cbc(key, iv, { disablePadding: true }).encrypt(unhex(f[4] ?? "")));
    case "ctr": return hex(ctr(key, iv).encrypt(unhex(f[4] ?? "")));
    case "gcmsiv": {
      const c = gcmsiv(key, iv, aad);
      const sealed = c.encrypt(unhex(f[4] ?? ""));
      return hex(sealed) + " " + hex(gcmsiv(key, iv, aad).decrypt(sealed));
    }
    case "chacha": return hex(chacha20orig(key, iv, unhex(f[4] ?? "")));
    case "salsa": return hex(new _SHA512().update(salsa20(key, iv, new Uint8Array(Number(f[4])))).digest());
    case "chachapoly": return hex(chacha20poly1305(key, iv, aad).encrypt(unhex(f[4] ?? "")));
    case "xchachapoly": return hex(xchacha20poly1305(key, iv, aad).encrypt(unhex(f[4] ?? "")));
    case "secretbox": return hex(xsalsa20poly1305(key, iv).encrypt(unhex(f[4] ?? "")));
    default: return hex(new Poly1305(key).update(unhex(f[4] ?? "")).digest());
  }
}
${loop}` },
  // prime, a, b
  field: { uses: ["curves/abstract/modular.ts"], body: `import { Field, FpInvertBatch, invert, mod, pow } from "./curves/abstract/modular.ts";
${head}function run(f: string[]): string {
  const p = BigInt(f[0] ?? "0");
  const a = BigInt(f[1] ?? "0");
  const b = BigInt(f[2] ?? "0");
  const Fp = Field(p);
  const x = Fp.create(mod(a, p));
  const y = Fp.create(mod(b, p));
  const out: bigint[] = [mod(-a, p), Fp.add(x, y), Fp.sub(x, y), Fp.mul(x, y), Fp.sqr(x), Fp.neg(x), pow(x, y, p), Fp.pow(x, 65537n)];
  if (x !== 0n) out.push(invert(x, p), Fp.inv(x), Fp.div(y, x));
  for (const v of FpInvertBatch(Fp, [x, y, Fp.mul(x, y)], true)) out.push(v);
  out.push(Fp.sqrt(Fp.sqr(x)));
  return out.map(v => v.toString(16)).join(",") + " " + hex(Fp.toBytes(x)) + " " + String(Fp.fromBytes(Fp.toBytes(y)) === y);
}
${loop}` },
};

const read = (dir, path) => readFileSync(join(dir, path), "utf8");
const json = (dir, path) => JSON.parse(read(dir, path));
const toHex = text => Buffer.from(text, "utf8").toString("hex");
const b64 = text => Buffer.from(text, "base64").toString("hex");

/** Vectors in the files that are read, and why some are left out. */
let tally = { source: 0, converted: 0, skipped: {} };
function count(kept, skipped = {}) {
  tally.source += kept;
  tally.converted += kept;
  for (const [reason, n] of Object.entries(skipped)) {
    if (!n) continue;
    tally.source += n;
    tally.skipped[reason] = (tally.skipped[reason] ?? 0) + n;
  }
  return kept;
}

/** An input of one driver. `checks` is counted from the source. Without `want`, Node's run of the same program decides. */
function input(id, rows, checks, want) {
  if (!rows.length) throw Error(`${id}: no vectors`);
  if (checks !== rows.length) throw Error(`${id}: the source has ${checks} vectors, ${rows.length} rows were made`);
  if (want && want.length !== rows.length) throw Error(`${id}: ${rows.length} rows, ${want.length} answers`);
  return { id, checks, text: rows.map(r => r.join("\t")).join("\n"),
    ...(want && { expected: want.map((w, i) => `${i} ${w}\n`).join("") + `checks ${checks}\n` }) };
}
const official = (id, list, checks) => input(id, list.map(v => v.row), checks, list.map(v => v.want));

/** NIST CAVP style files: Len in bits, only whole bytes are usable here. */
export function kat(text, field) {
  const out = [];
  for (const m of text.matchAll(/^Len = (\d+)\r?\nMsg = ([0-9A-F]*)\r?\n(\w+) = ([0-9A-F]+)/gm)) {
    if (m[3] !== field) throw Error(`unexpected field ${m[3]}`);
    const len = Number(m[1]);
    if (len % 8) continue;
    out.push({ msg: m[2].slice(0, len / 4).toLowerCase(), digest: m[4].toLowerCase() });
  }
  if (!out.length) throw Error("no vectors read");
  return out;
}

/** Deterministic bytes, for inputs where only Node gives the answer. */
const bytes = (tag, n) => {
  let out = "";
  for (let i = 0; out.length < n * 2; i++) out += createHash("sha256").update(`${tag}/${i}`).digest("hex");
  return out.slice(0, n * 2);
};

const SHA2 = ["224", "256", "384", "512", "512_224", "512_256"];

function sha2Inputs() {
  // FIPS 180-4 examples.
  const abc = [
    "23097d223405d8228642a477bda255b32aadbce4bda0b3f7e36c9da7",
    "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    "cb00753f45a35e8bb5a03d699ac65007272c32ab0eded1631a8b605a43ff5bed8086072ba1e7cc2358baeca134c825a7",
    "ddaf35a193617abacc417349ae20413112e6fa4e89a97ea20a9eeee64b55d39a2192992a274fc1a836ba3c23a3feebbd454d4423643ce80e2a9ac94fa54ca49f",
    "4634270f707b6a54daae7530460842e20e37ed265ceee9a43e8924aa",
    "53048e2681941ef99b2e29b76b4c7dabe4c2d0c634fc6d46e0e2f13107e7af23",
  ].map((want, i) => ({ row: [SHA2[i], "616263", "64"], want }));
  // Lengths around the block boundaries, fed through update() in pieces; generated here, Node decides.
  const rows = [];
  for (const alg of SHA2) {
    for (let len = 0; len <= 300; len++) rows.push([alg, bytes(alg + len, len), String([1, 7, 63, 64, 65, 128, 4096][len % 7])]);
    rows.push([alg, bytes(alg, 100000), "977"]);
  }
  return [official("fips-abc", abc, count(6)), input("lengths", rows, count(SHA2.length * 302))];
}

function sha3Inputs(dir) {
  const of = (name, field, block, suffix, out, xof) => {
    const text = read(dir, `hashes/test/vectors/ShortMsgKAT_${name}.txt`);
    const lengths = [...text.matchAll(/^Len = (\d+)/gm)].map(m => Number(m[1]));
    const whole = lengths.filter(n => n % 8 === 0).length;
    return official(name, kat(text, field).map(v => ({ row: [block, suffix, out ?? v.digest.length / 2, xof, v.msg], want: v.digest })),
      count(whole, { "message length is not whole bytes": lengths.length - whole }));
  };
  return [
    of("SHA3-224", "MD", 144, 6, 28, 0), of("SHA3-256", "MD", 136, 6, 32, 0),
    of("SHA3-384", "MD", 104, 6, 48, 0), of("SHA3-512", "MD", 72, 6, 64, 0),
    of("SHAKE128", "Squeezed", 168, 31, undefined, 1), of("SHAKE256", "Squeezed", 136, 31, undefined, 1),
  ];
}

function blakeInputs(dir) {
  const all = json(dir, "hashes/test/vectors/blake2-kat.json");
  const two = all.filter(v => v.hash === "blake2b" || v.hash === "blake2s")
    .map(v => ({ row: [v.hash, v.in, v.key, v.out.length / 2, ""], want: v.out }));
  const serial = all.filter(v => /^blake2[bs]$/.test(v.hash)).length;
  const b3 = json(dir, "hashes/test/vectors/blake3.json");
  const three = b3.cases.flatMap(c => {
    const msg = Buffer.from(Array.from({ length: c.input_len }, (_, i) => i % 251)).toString("hex");
    return [["", "", c.hash], [toHex(b3.key), "", c.keyed_hash], ["", toHex(b3.context_string), c.derive_key]]
      .map(([key, context, want]) => ({ row: ["blake3", msg, key, want.length / 2, context], want }));
  });
  return [official("blake2", two, count(serial, { "parallel blake2 variants, not in noble": all.length - serial })),
    official("blake3", three, count(b3.cases.length * 3))];
}

function cipherInputs(dir) {
  const v = name => json(dir, `ciphers/test/vectors/${name}.json`);
  const modes = ["ecb", "cbc", "ctr"];
  const nistAll = v("nist_800_38a");
  const nist = nistAll.filter(t => modes.includes(t.cipher)).map(t => ({
    row: [t.cipher, t.key, t.iv ?? "", "", t.blocks.map(b => b.plaintext).join("")],
    want: t.blocks.map(b => b.ciphertext).join("") }));
  const nistKept = [...read(dir, "ciphers/test/vectors/nist_800_38a.json").matchAll(/"cipher":\s*"(ecb|cbc|ctr)"/g)].length;
  const siv = v("siv");
  const sivSets = ["aes128", "aes256", "counterWrap"];
  const sivOther = Object.entries(siv).filter(([k, list]) => !sivSets.includes(k) && Array.isArray(list)).reduce((a, [, l]) => a + l.length, 0);
  const gcmsiv = sivSets.flatMap(k => siv[k]).map(t => ({
    row: ["gcmsiv", t.key, t.nonce, t.AAD, t.plaintext], want: `${t.result} ${t.plaintext}` }));
  const chacha = v("stablelib_chacha20").map(t => ({
    row: ["chacha", t.key, t.nonce, "", "00".repeat(t.stream.length / 2)], want: t.stream }));
  const salsa = v("stablelib_salsa20").map(t => ({ row: ["salsa", t.key, t.nonce, "", t.length], want: t.digest }));
  const aead = (mode, name) => v(name).map(t => ({ row: [mode, t.key, t.nonce, t.aad, t.msg], want: t.result }));
  const box = v("tweetnacl_secretbox").map(([key, nonce, msg, sealed]) => ({
    row: ["secretbox", b64(key), b64(nonce), "", b64(msg)], want: b64(sealed) }));
  const poly = v("stablelib_poly1305").map(t => ({ row: ["poly1305", t.key, "", "", t.data], want: t.mac }));
  const all = (id, list, name) => official(id, list, count(v(name).length));
  return [
    official("nist-800-38a", nist, count(nistKept, { "a NIST mode the driver does not build": nistAll.length - nistKept })),
    official("gcm-siv", gcmsiv, count(sivSets.reduce((a, k) => a + siv[k].length, 0), { "siv.json set that is not GCM-SIV": sivOther })),
    all("chacha20", chacha, "stablelib_chacha20"), all("salsa20", salsa, "stablelib_salsa20"),
    all("chacha20poly1305", aead("chachapoly", "stablelib_chacha20poly1305"), "stablelib_chacha20poly1305"),
    all("xchacha20poly1305", aead("xchachapoly", "stablelib_xchacha20poly1305"), "stablelib_xchacha20poly1305"),
    all("secretbox", box, "tweetnacl_secretbox"), all("poly1305", poly, "stablelib_poly1305"),
  ];
}

function fieldInputs() {
  const primes = {
    secp256k1: 2n ** 256n - 2n ** 32n - 977n,
    ed25519: 2n ** 255n - 19n,
    bls12_381: 0x1a0111ea397fe69a4b1ba7b6434bacd764774b84f38512bf6730d2a0f6b0f6241eabfffeb153ffffb9feffffffffaaabn,
    p521: 2n ** 521n - 1n,
    goldilocks: 2n ** 64n - 2n ** 32n + 1n,
    small: 65537n,
  };
  return Object.entries(primes).map(([name, p]) => {
    const n = p.toString(16).length + 3 >> 1;
    const edges = [0n, 1n, 2n, p - 1n, p - 2n, p, p + 1n];
    const rows = edges.map((a, i) => [p, a, BigInt(i) + 3n]);
    for (let i = 0; i < 40; i++) rows.push([p, BigInt("0x" + bytes(name + "a" + i, n)), BigInt("0x" + bytes(name + "b" + i, n))]);
    return input(name, rows, count(edges.length + 40));
  });
}

export function convert(dir, { limit }) {
  tally = { source: 0, converted: 0, skipped: {} };
  const inputs = { sha2: sha2Inputs, sha3: sha3Inputs, blake: blakeInputs, cipher: cipherInputs, field: fieldInputs };
  return Object.entries(drivers).slice(0, limit).map(([id, d]) =>
    ({ id, files: { "main.ts": d.body, ...sources(dir, d.uses) }, inputs: inputs[id](dir) }));
}

export const accounting = () => tally;

/** The column of each driver's row that carries data; a changed digit there changes that row's answer and nothing else. */
const DATA = { sha2: () => 1, sha3: () => 4, blake: () => 1, cipher: r => (r[0] === "salsa" ? 1 : 4), field: () => 1 };

export function sabotage(program, input) {
  const rows = input.text.split("\n").map(r => r.split("\t"));
  const column = DATA[program.id](rows[0]);
  const row = rows.find(r => r[column] !== "");
  if (!row) throw Error(`${program.id}/${input.id}: no row to break`);
  const last = row[column].at(-1);
  row[column] = row[column].slice(0, -1) + (last === "1" ? "2" : "1");
  return { text: rows.map(r => r.join("\t")).join("\n") };
}

export function selfTest() {
  const got = kat("Len = 3\nMsg = 06\nMD = AA\n\nLen = 8\nMsg = CC\nMD = BB\n", "MD");
  if (JSON.stringify(got) !== '[{"msg":"cc","digest":"bb"}]') throw Error("noble KAT reader");
  if (official("t", [{ row: ["a", 1], want: "x" }], 1).expected !== "0 x\nchecks 1\n") throw Error("noble input");
  const broken = sabotage({ id: "sha2" }, { id: "t", text: "256\t\t1\n256\tab\t1" });
  if (broken.text !== "256\t\t1\n256\ta1\t1") throw Error("noble sabotage");
  for (const bad of [() => kat("Len = 3\nMsg = 06\nMD = AA\n", "MD"), () => input("t", [], 0), () => input("t", [[1]], 2),
    () => input("t", [[1]], 1, [])]) {
    let refused = false;
    try { bad(); } catch { refused = true; }
    if (!refused) throw Error("noble converter accepted damaged input");
  }
}
