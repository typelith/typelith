// Regenerate the Wycheproof programs from the pinned JSON files.
//   node tests/wpt/webcrypto/generate.mjs <download-dir> [--update-manifest]
// Every vector of an expressible group is emitted: valid, invalid AND acceptable. A group the lith:crypto API cannot
// express (AES-GCM / ChaCha20 nonce != 96 bit, 192-bit AES keys, tag != 128 bit) is counted in the manifest as
// unsupportedByApi with the reason; nothing is dropped silently. tests/corpus-ext/expected-totals.json pins the
// totals: this script fails when the upstream files, the emitted programs and the manifest disagree, and only
// --update-manifest rewrites the manifest (a deliberate, reviewed act).
//
// Programs (one per class, so one failing class never hides the others):
//   wyche-<file>.ts            valid vectors      each line must produce the known answer
//   wyche-<file>-invalid.ts    invalid vectors    each line must be `reject` / mismatch; `accept` is a bypass
//   wyche-<file>-acceptable.ts acceptable vectors Wycheproof allows both; the expected line is the Node 26 / OpenSSL answer
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import * as reference from "../../../packages/host-node/src/lith/crypto.mjs";

const here = import.meta.dirname;
const manifestPath = join(here, "../../corpus-ext/expected-totals.json");
const { values: args, positionals } = parseArgs({ allowPositionals: true, options: { "update-manifest": { type: "boolean" } } });
if (positionals.length !== 1) throw Error("usage: generate.mjs <download-dir> [--update-manifest]");
const { revision, sha256 } = JSON.parse(readFileSync(join(here, "sources.json")));

// kind: aead | mac | kdf | verify. `alg` picks the lith:crypto export for a group (undefined = not expressible).
const targets = {
  aes_gcm: { kind: "aead", alg: g => g.ivSize === 96 && g.tagSize === 128 && { 128: "aes128Gcm", 256: "aes256Gcm" }[g.keySize],
    why: "nonce != 96 bit, tag != 128 bit or 192-bit key: lith:crypto exposes aes128Gcm / aes256Gcm with a 12-byte nonce and a 16-byte tag" },
  chacha20_poly1305: { kind: "aead", alg: g => g.ivSize === 96 && g.tagSize === 128 && g.keySize === 256 && "chacha20Poly1305",
    why: "nonce != 96 bit: lith:crypto exposes chacha20Poly1305 with a 12-byte nonce" },
  ed25519: { kind: "verify", alg: () => "ed25519", key: g => g.publicKey.pk },
  ecdsa_secp256r1_sha256_p1363: { kind: "verify", alg: () => "p256", key: g => g.publicKey.uncompressed },
  hmac_sha1: { kind: "mac", alg: () => "sha1" }, hmac_sha256: { kind: "mac", alg: () => "sha256" },
  hmac_sha384: { kind: "mac", alg: () => "sha384" }, hmac_sha512: { kind: "mac", alg: () => "sha512" },
  hkdf_sha256: { kind: "kdf", alg: () => "sha256" },
};

// The files whose algorithm only crypto.subtle has. A program is a table of rows and one async function that answers a row: `accept` or
// `reject`. It runs in Node as it is, which answers the acceptable vectors.
// They go to tests/webcrypto and e2e-subtle-interop.test.mjs runs them.
const verifying = (algorithm, use) => ({
  row: (t, g) => [g.publicKeyDer, t.msg, t.sig],
  code: `const key = await crypto.subtle.importKey("spki", un(a), ${algorithm}, false, ["verify"]);
  return await crypto.subtle.verify(${use}, key, un(c), un(b)) ? "accept" : "reject";` });
const subtleDir = join(here, "../../webcrypto");
const subtleTargets = {
  ecdsa_secp384r1_sha384_p1363: verifying('{ name: "ECDSA", namedCurve: "P-384" }', '{ name: "ECDSA", hash: "SHA-384" }'),
  // the vectors with e = 3 are valid; ring takes e >= 65537
  rsa_signature_2048_sha256: { ...verifying('{ name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }', '"RSASSA-PKCS1-v1_5"'), limit: g => g.publicKey.publicExponent !== "010001" },
  rsa_pss_2048_sha256_mgf1_32: verifying('{ name: "RSA-PSS", hash: "SHA-256" }', '{ name: "RSA-PSS", saltLength: 32 }'),
};
const classes = ["valid", "invalid", "acceptable"];
const bytes = hex => 'bytes("' + hex + '")';

/** Outcome of a vector under the Node 26 reference (only used for `acceptable`, where Wycheproof allows both answers). */
function nodeAnswer(kind, alg, t, group, spec) {
  const b = hex => Buffer.from(hex, "hex");
  try {
    if (kind === "verify") return reference[alg].verify(b(spec.key(group)), b(t.msg), b(t.sig)) ? "accept" : "reject";
    throw Error("no acceptable vectors expected for " + kind);
  } catch (e) {
    if (/no acceptable/.test(String(e))) throw e;
    return "reject";
  }
}

function line(kind, alg, t, group, spec, cls) {
  const b = bytes;
  if (kind === "verify") {
    const call = `verdict(() => ${alg}.verify(${b(spec.key(group))}, ${b(t.msg)}, ${b(t.sig)}))`;
    const answer = cls === "acceptable" ? nodeAnswer(kind, alg, t, group, spec) : cls === "valid" ? "accept" : "reject";
    return [[`console.log(${t.tcId}, ${call});`, `${t.tcId} ${answer}`]];
  }
  if (kind === "aead") {
    const open = `outcome("${t.key}", k => ${alg}.open(k, ${[t.iv, t.ct + t.tag, t.aad].map(b).join(", ")}))`;
    if (cls === "invalid") return [[`console.log(${t.tcId}, ${open});`, `${t.tcId} reject`]];
    const seal = `outcome("${t.key}", k => ${alg}.seal(k, ${[t.iv, t.msg, t.aad].map(b).join(", ")}))`;
    return [[`console.log(${t.tcId}, ${seal});`, `${t.tcId} accept:${t.ct + t.tag}`],
      [`console.log(${t.tcId}, ${open});`, `${t.tcId} accept:${t.msg}`]];
  }
  if (kind === "mac") {
    const n = t.tag.length;
    const call = `toHex(hmac(${alg}, ${b(t.key)}, ${b(t.msg)})).slice(0, ${n})`;
    return cls === "valid" ? [[`console.log(${t.tcId}, ${call});`, `${t.tcId} ${t.tag}`]]
      : [[`console.log(${t.tcId}, ${call} === "${t.tag}");`, `${t.tcId} false`]];
  }
  const call = `outcome(() => hkdf(${alg}, ${[t.ikm, t.salt, t.info].map(b).join(", ")}, ${t.size}))`;
  return [[`console.log(${t.tcId}, ${call});`, `${t.tcId} ${cls === "valid" ? "accept:" + t.okm : "reject"}`]];
}

const header = (imports, kind) => `import { ${[...imports].join(", ")} } from "lith:crypto";
function bytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}
${kind === "verify" ? `// Any throw counts as a rejection: the contract is that no invalid input verifies.
function verdict(f: () => boolean): string {
  try { return f() ? "accept" : "reject"; } catch { return "reject"; }
}` : kind === "aead" ? `function outcome(hex: string, f: (k: SecretKey) => Uint8Array): string {
  try { using k = SecretKey.from(bytes(hex)); return "accept:" + toHex(f(k)); } catch { return "reject"; }
}` : kind === "kdf" ? `function outcome(f: () => SecretKey): string {
  try { using k = f(); const raw = k.exportBytes(); try { return "accept:" + toHex(raw); } finally { raw.fill(0); } } catch { return "reject"; }
}` : `function outcome(f: () => Uint8Array): string {
  try { return "accept:" + toHex(f()); } catch { return "reject"; }
}`}
`;

const manifest = { revision, files: {} };
const programs = {};
for (const [file, spec] of Object.entries(targets)) {
  const raw = readFileSync(join(positionals[0], file + "_test.json"));
  if (createHash("sha256").update(raw).digest("hex") !== sha256[file]) throw Error("SHA-256 mismatch: " + file);
  const json = JSON.parse(raw);
  const total = json.testGroups.reduce((n, g) => n + g.tests.length, 0);
  if (total !== json.numberOfTests) throw Error(`${file}: numberOfTests ${json.numberOfTests} != ${total}`);
  const executed = { valid: 0, invalid: 0, acceptable: 0 }, unsupported = { valid: 0, invalid: 0, acceptable: 0 };
  const out = {};
  const bucket = (cls, flag) => out[cls === "acceptable" ? "acceptable-" + (flag ?? "unflagged").toLowerCase() : cls] ??= { lines: [], expected: [], imports: new Set(), n: 0, cls };
  const seen = new Set();
  for (const group of json.testGroups) {
    const alg = spec.alg(group);
    for (const t of group.tests) {
      if (!classes.includes(t.result)) throw Error(`${file} #${t.tcId}: unknown result ${t.result}`);
      if (seen.has(t.tcId)) throw Error(`${file}: duplicate tcId ${t.tcId}`);
      seen.add(t.tcId);
      if (!alg) { unsupported[t.result]++; continue; }
      executed[t.result]++;
      const o = bucket(t.result, t.flags?.[0]);
      o.n++;
      o.imports.add(alg);
      o.imports.add(spec.kind === "mac" ? "hmac" : spec.kind === "kdf" ? "hkdf" : alg);
      if (spec.kind !== "verify") o.imports.add("toHex");
      if (spec.kind === "aead" || spec.kind === "kdf") o.imports.add("SecretKey");
      for (const [code, answer] of line(spec.kind, alg, t, group, spec, t.result)) { o.lines.push(code); o.expected.push(answer); }
    }
  }
  const acceptableBy = {};
  for (const [name, o] of Object.entries(out)) {
    const stem = "wyche-" + file + (name === "valid" ? "" : "-" + name);
    writeFileSync(join(here, stem + ".ts"), `// C2SP/wycheproof ${file}_test.json (${name}), generated by generate.mjs from revision ${revision.slice(0, 12)}
` + header(o.imports, spec.kind) + o.lines.join("\n") + "\n");
    writeFileSync(join(here, stem + ".expected"), o.expected.join("\n") + "\n");
    programs[stem] = o.n;
    if (o.cls === "acceptable") acceptableBy[name.slice("acceptable-".length)] = o.n;
  }
  manifest.files[file] = { sha256: sha256[file], numberOfTests: json.numberOfTests, executed,
    ...(Object.keys(acceptableBy).length ? { acceptableBy } : {}),
    ...(spec.why && Object.values(unsupported).some(Boolean) ? { unsupportedByApi: { ...unsupported, reason: spec.why } } : {}) };
  if (Object.values(executed).reduce((a, b) => a + b, 0) + Object.values(unsupported).reduce((a, b) => a + b, 0) !== total) throw Error(file + ": lost vectors");
}
for (const [file, spec] of Object.entries(subtleTargets)) {
  const raw = readFileSync(join(positionals[0], file + "_test.json"));
  if (createHash("sha256").update(raw).digest("hex") !== sha256[file]) throw Error("SHA-256 mismatch: " + file);
  const json = JSON.parse(raw), executed = { valid: 0, invalid: 0, acceptable: 0 }, out = {};
  for (const g of json.testGroups) for (const t of g.tests) {
    if (!classes.includes(t.result)) throw Error(`${file} #${t.tcId}: unknown result ${t.result}`);
    executed[t.result]++;
    const o = out[t.result] ??= { rows: [], expected: [], limited: [], keys: [] };
    const row = spec.row(t, g);
    // one key serves a whole group: written once
    if (o.keys.at(-1) !== row[0]) o.keys.push(row[0]);
    o.rows.push(`  [${t.tcId}, ${o.keys.length - 1}, "${row[1]}", "${row[2]}"],`);
    o.expected.push(t.tcId + " " + (t.result === "valid" ? "accept" : "reject"));
    o.limited.push(spec.limit?.(g) ? t.tcId + " reject" : o.expected.at(-1));
  }
  if (executed.valid + executed.invalid + executed.acceptable !== json.numberOfTests) throw Error(file + ": lost vectors");
  for (const [cls, o] of Object.entries(out)) {
    const stem = "wyche-" + file + (cls === "valid" ? "" : "-" + cls), path = join(subtleDir, stem + ".ts");
    writeFileSync(path, `// C2SP/wycheproof ${file}_test.json (${cls}), generated by generate.mjs from revision ${revision.slice(0, 12)}
const un = (s: string): Uint8Array => Uint8Array.fromHex(s);
async function answer(a: string, b: string, c: string): Promise<string> {
  ${spec.code}
}
const keys = [\n${o.keys.map(k => `  "${k}",`).join("\n")}\n];
const rows: [number, number, string, string][] = [\n${o.rows.join("\n")}\n];
for (const [id, key, b, c] of rows) console.log(id, await answer(keys[key]!, b, c).catch(() => "reject"));
`);
    const node = execFileSync(process.execPath, ["--no-warnings", path], { encoding: "utf8" }), expected = o.expected.join("\n") + "\n";
    if (cls !== "acceptable" && node !== expected) throw Error(stem + ": Node disagrees with Wycheproof");
    writeFileSync(path.replace(/ts$/, "expected"), cls === "valid" ? o.limited.join("\n") + "\n" : node);
  }
}
manifest.programs = programs;

const totals = JSON.parse(readFileSync(manifestPath, "utf8"));
if (args["update-manifest"]) {
  totals.wycheproof = manifest;
  writeFileSync(manifestPath, JSON.stringify(totals, null, 2) + "\n");
  console.log("manifest updated");
} else if (JSON.stringify(totals.wycheproof) !== JSON.stringify(manifest)) {
  throw Error("generated Wycheproof totals differ from tests/corpus-ext/expected-totals.json; review and rerun with --update-manifest");
}
for (const [file, m] of Object.entries(manifest.files))
  console.log(file.padEnd(30), JSON.stringify(m.executed), m.unsupportedByApi ? "unsupported " + JSON.stringify({ valid: m.unsupportedByApi.valid, invalid: m.unsupportedByApi.invalid }) : "");
