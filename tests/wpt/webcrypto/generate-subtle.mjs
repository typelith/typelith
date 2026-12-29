// The vectors and failure cases of WPT WebCryptoAPI, as programs over crypto.subtle.
//   node tests/wpt/webcrypto/generate-subtle.mjs <directory with the files named in wpt-subtle.json>
// A row is one WPT subtest: a name, WPT's answer and the call. The program prints `pass`, or what came out instead. Node must pass every
// row. `limit` names the rows whose algorithm or parameter lith does not have: there lith answers NotSupportedError.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";

const { revision, sha256 } = JSON.parse(readFileSync(join(import.meta.dirname, "wpt-subtle.json"), "utf8"));
const source = (name) => {
  const text = readFileSync(join(process.argv[2], name + ".js"), "utf8");
  if (createHash("sha256").update(text).digest("hex") !== sha256[name]) throw Error("SHA-256 mismatch: " + name);
  return text;
};
/** Evaluates WPT files together and answers `expression` in them. */
const load = (names, expression) => vm.runInNewContext(names.map(source).join("\n") + "\n;" + expression, { Uint8Array, structuredClone, Object });
const hex = (b) => Buffer.from(b).toString("hex");

const rows = [], values = new Map();
const un = (b) => {
  const text = hex(b);
  if (text.length < 40) return `un("${text}")`;
  if (!values.has(text)) values.set(text, "b" + values.size);
  return values.get(text);
};
const row = (name, want, code, limit = false) => rows.push({ name, want, code, limit });
const text = JSON.stringify;
/** An algorithm object as source. */
const object = (o) => "{ " + Object.entries(o).filter(([, v]) => v !== undefined).map(([k, v]) => `${k}: ${v instanceof Uint8Array ? un(v) : text(v)}`).join(", ") + " }";

// ---- encrypt_decrypt/aes.js ----
function aes({ passing, failing }, limited) {
  for (const v of passing) {
    const alg = object(v.algorithm), key = un(v.keyBuffer), name = text(v.algorithm.name), limit = limited(v);
    const call = (op, usages, data, use = alg) => `crypt("${op}", ${name}, ${key}, ${text(usages)}, ${use}, ${data})`;
    row(v.name, hex(v.result), call("encrypt", ["encrypt", "decrypt"], un(v.plaintext)), limit);
    row(v.name + " decryption", hex(v.plaintext), call("decrypt", ["encrypt", "decrypt"], un(v.result)), limit);
    row(v.name + " with mismatched key and algorithm", "InvalidAccessError", call("encrypt", ["encrypt"], un(v.plaintext), '{ name: "AES-CBC", iv: new Uint8Array(16) }'), true);
    row(v.name + " without encrypt usage", "InvalidAccessError", call("encrypt", ["decrypt"], un(v.plaintext)), limit && v.keyBuffer.length === 24);
    row(v.name + " without decrypt usage", "InvalidAccessError", call("decrypt", ["encrypt"], un(v.result)), limit && v.keyBuffer.length === 24);
  }
  for (const v of failing) for (const op of ["encrypt", "decrypt"])
    row(v.name + " " + op, "OperationError", `crypt("${op}", ${text(v.algorithm.name)}, ${un(v.keyBuffer)}, ["encrypt", "decrypt"], ${object(v.algorithm)}, ${un(op === "encrypt" ? v.plaintext : v.result)})`, limited(v) && v.keyBuffer.length === 24);
}
// ---- sign_verify/{hmac,ecdsa,rsa,eddsa}.js ----
function signature(v, importing, using, limited, exact) {
  const data = v.plaintext ?? v.data, spki = un(v.publicKeyBuffer), pkcs8 = un(v.privateKeyBuffer), make = object(importing), use = object(using), sig = un(v.signature);
  const verify = (usages, s, d) => `verify("spki", ${spki}, ${make}, ${text(usages)}, ${use}, ${s}, ${d})`;
  row(v.name + " verification", "true", verify(["verify"], sig, un(data)), limited);
  row(v.name + " verification with altered signature", "false", verify(["verify"], `changed(${sig})`, un(data)), limited);
  row(v.name + " verification with altered data", "false", verify(["verify"], sig, `changed(${un(data)})`), limited);
  row(v.name + " verification failure due to shortened signature", "false", verify(["verify"], `${sig}.subarray(0, -1)`, un(data)), limited);
  row(v.name + " verifying without verify usage", "InvalidAccessError", verify([], sig, un(data)), limited === "import");
  row(v.name + " verifying with the private key", "InvalidAccessError", `verify("pkcs8", ${pkcs8}, ${make}, ["sign"], ${use}, ${sig}, ${un(data)})`, limited === "import");
  row(v.name + " round trip", "true", `trip(${pkcs8}, ${spki}, ${make}, ${use}, ${un(data)})`, limited);
  if (exact) row(v.name + " signature", hex(v.signature), `sign("pkcs8", ${pkcs8}, ${make}, ${use}, ${un(data)})`, limited);
}

aes(load(["aes_common_fixtures", "aes_gcm_96_iv_fixtures", "aes_gcm_vectors"], "getTestVectors()"), (v) => v.keyBuffer.length === 24 || ![undefined, 128].includes(v.algorithm.tagLength));
for (const v of load(["hmac_vectors"], "getTestVectors()")) {
  const make = object({ name: "HMAC", hash: v.hash }), key = un(v.keyBuffer), data = un(v.plaintext), sig = un(v.signature);
  row(v.name + " signature", hex(v.signature), `sign("raw", ${key}, ${make}, "HMAC", ${data})`);
  for (const [what, want, s, d, usages] of [["", "true", sig, data, ["verify"]], [" with altered signature", "false", `changed(${sig})`, data, ["verify"]], [" with altered data", "false", sig, `changed(${data})`, ["verify"]],
    [" failure due to short signature", "false", sig + ".subarray(0, -1)", data, ["verify"]], [" without verify usage", "InvalidAccessError", sig, data, ["sign"]]])
    row(v.name + " verification" + what, want, `verify("raw", ${key}, ${make}, ${text(usages)}, "HMAC", ${s}, ${d})`);
}
const pairs = { "P-256": "SHA-256", "P-384": "SHA-384" };
const curve = (v) => v.namedCurve === "P-521" ? "import" : pairs[v.namedCurve] !== v.hashName;
for (const v of load(["ecdsa_vectors"], "getTestVectors()")) signature(v, { name: "ECDSA", namedCurve: v.namedCurve }, { name: "ECDSA", hash: v.hashName }, curve(v), false);
for (const v of load(["ecdsa_vectors"], "getInvalidTestVectors()"))
  row(v.name, "false", `verify("spki", ${un(v.publicKeyBuffer)}, ${object({ name: "ECDSA", namedCurve: v.namedCurve })}, ["verify"], ${object({ name: "ECDSA", hash: v.hashName })}, ${un(v.signature)}, ${un(v.plaintext)})`, curve(v));
for (const [file, exact] of [["rsa_pkcs_vectors", true], ["rsa_pss_vectors", false]]) for (const v of load(["rsa_key_fixtures", file], "getTestVectors()")) {
  const digest = { "SHA-1": 20, "SHA-256": 32, "SHA-384": 48, "SHA-512": 64 }[v.hash];
  const limited = v.hash === "SHA-1" ? "import" : v.algorithm.saltLength !== undefined && v.algorithm.saltLength !== digest;
  signature(v, { name: v.algorithm.name, hash: v.hash }, v.algorithm, limited, exact);
}
for (const v of load(["eddsa_vectors"], 'getTestVectors("Ed25519")')) signature(v, { name: "Ed25519" }, { name: "Ed25519" }, false, true);
for (const v of load(["eddsa_vectors"], "kSmallOrderTestCases.Ed25519"))
  row("Ed25519 small-order key, test " + v.id, String(v.verified), `verify("raw", ${un(v.keyData)}, { name: "Ed25519" }, ["verify"], { name: "Ed25519" }, ${un(v.signature)}, ${un(v.message)})`);
for (const [name, file] of [["HKDF", "hkdf_vectors"], ["PBKDF2", "pbkdf2_vectors"]]) {
  const t = load([file], "getTestData()"), secrets = t.derivedKeys ?? t.passwords;
  for (const [secret, bySalt] of Object.entries(t.derivations)) for (const [salt, byHash] of Object.entries(bySalt)) for (const [hash, last] of Object.entries(byHash)) for (const [which, want] of Object.entries(last)) {
    const how = { name, hash, salt: t.salts[salt], ...(name === "HKDF" ? { info: t.infos[which] } : { iterations: Number(which) }) }, title = `${name} ${secret} secret, ${salt} salt, ${hash}, ${which}`;
    const derive = (algorithm, length, usages = '["deriveBits"]') => `derive("${name}", ${un(secrets[secret])}, ${usages}, ${object(algorithm)}, ${length})`;
    row(title, hex(want), derive(how, 256));
    if (which !== "normal" && which !== "1000") continue; // the failures do not depend on the last parameter
    row(title + " with 0 length", "", derive(how, 0));
    row(title + " with non-multiple of 8 length", "OperationError", derive(how, 44));
    row(title + " with bad hash name", "NotSupportedError", derive({ ...how, hash: "SHA256" }, 256));
    row(title + " with missing deriveBits usage", "InvalidAccessError", derive(how, 256, '["deriveKey"]'));
    if (name === "PBKDF2") row(title + " with 0 iterations", "OperationError", derive({ ...how, iterations: 0 }, 256));
  }
}

const head = `const un = (s: string): Uint8Array => Uint8Array.fromHex(s), hex = (b: ArrayBuffer): string => new Uint8Array(b).toHex();
type Make = AlgorithmIdentifier | HmacImportParams | EcKeyImportParams | RsaHashedImportParams;
type Use = AlgorithmIdentifier | EcdsaParams | RsaPssParams;
function changed(b: Uint8Array): Uint8Array {
  const out = b.slice();
  out[0] = 255 - out[0]!;
  return out;
}
async function check(name: string, want: string, work: () => Promise<string>): Promise<void> {
  let got = "";
  try { got = await work(); } catch (e) { got = (e as Error).name; }
  console.log(name + ": " + (got === want ? "pass" : got));
}
async function crypt(op: "encrypt" | "decrypt", name: string, raw: Uint8Array, usages: KeyUsage[], use: AesGcmParams, data: Uint8Array): Promise<string> {
  const key = await crypto.subtle.importKey("raw", raw, name, false, usages);
  return hex(op === "encrypt" ? await crypto.subtle.encrypt(use, key, data) : await crypto.subtle.decrypt(use, key, data));
}
async function sign(format: "raw" | "pkcs8", bytes: Uint8Array, make: Make, use: Use, data: Uint8Array): Promise<string> {
  return hex(await crypto.subtle.sign(use, await crypto.subtle.importKey(format, bytes, make, false, ["sign"]), data));
}
async function verify(format: "raw" | "spki" | "pkcs8", bytes: Uint8Array, make: Make, usages: KeyUsage[], use: Use, signature: Uint8Array, data: Uint8Array): Promise<string> {
  return String(await crypto.subtle.verify(use, await crypto.subtle.importKey(format, bytes, make, false, usages), signature, data));
}
async function trip(pkcs8: Uint8Array, spki: Uint8Array, make: Make, use: Use, data: Uint8Array): Promise<string> {
  return await verify("spki", spki, make, ["verify"], use, un(await sign("pkcs8", pkcs8, make, use, data)), data);
}
async function derive(name: string, secret: Uint8Array, usages: KeyUsage[], use: HkdfParams | Pbkdf2Params, length: number): Promise<string> {
  return hex(await crypto.subtle.deriveBits(use, await crypto.subtle.importKey("raw", secret, name, false, usages), length));
}
`;
const path = join(import.meta.dirname, "../../webcrypto/wpt-vectors.ts");
writeFileSync(path, `// web-platform-tests WebCryptoAPI at ${revision.slice(0, 12)} (BSD-3-Clause, tests/wpt/LICENSE.md), generated by generate-subtle.mjs
${head}
${[...values].map(([v, id]) => `const ${id} = un("${v}");`).join("\n")}
const cases: readonly (readonly [string, string, () => Promise<string>])[] = [
${rows.map((r) => `  [${text(r.name)}, "${r.want}", () => ${r.code}],`).join("\n")}
];
for (const [name, want, work] of cases) await check(name, want, work);
`);
const answers = (lith) => rows.map((r) => r.name + ": " + (lith && r.limit ? "NotSupportedError" : "pass") + "\n").join("");
const node = execFileSync(process.execPath, ["--no-warnings", path], { encoding: "utf8", maxBuffer: 1 << 24 }).split("\n"), want = answers(false).split("\n");
const wrong = want.flatMap((w, i) => w === node[i] ? [] : [`${node[i]} (WPT: ${rows[i]?.want.slice(0, 40)})`]);
if (wrong.length) { console.error(`Node differs from WPT in ${wrong.length} rows\n` + wrong.join("\n")); process.exitCode = 1; }
writeFileSync(path.replace(/ts$/, "expected"), answers(true));
console.log("rows", rows.length, "limits", rows.filter((r) => r.limit).length);
