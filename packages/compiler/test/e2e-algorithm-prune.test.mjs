// single-algorithm pruning: a program that uses one hash, cipher, signature or
// compression algorithm links none of the others. Each pair builds tests/prune/<pair>-one.ts and <pair>-all.ts in
// dev and release and counts, per unused family, the `nm` lines of the executable: 0 in the one-algorithm build, and more
// than 0 where every algorithm is used (the pattern really names that family's code). The <pair>-all programs are that
// control, so they share one executable per mode; each <pair>-one is linked alone, since its symbols are the subject.
// Name-selected entries: a literal name (`hash("sha256", …)`, `createHash("sha256")`, `crypto.subtle.digest("SHA-256", …)`)
// dispatches to the sigHash sub-entry, which reaches one algorithm leaf; a dynamic name keeps the merged entry and links all four.
// Both programs of a name pair print what Node prints for the same calls.
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { availableParallelism, tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { promisify } from "node:util";
import { bodyAsCase, caseBinary } from "./support/case-binary.mjs";
import { buildProgramAsync, runProgram } from "./support/build-program.mjs";

const execFileAsync = promisify(execFile);
const cwd = fileURLToPath(new URL("../../../", import.meta.url));
const SHA1 = /SHA1|sha1_|_sha1/;
const SHA512 = /SHA384|SHA512|sha512|sha384/;
const SECRET_KEY = /lithapp_lith_SecretKey_|lith_core[0-9a-z_]*6secret/;
const pairs = [
  // descriptor objects of lith:crypto (sha256.hash): SHA-1 and SHA-384/512 are separate ring descriptors and block functions;
  // also verifies cross-family crypto pruning (no ed25519 / p256 / aes / SecretKey symbols).
  {
    pair: "hash",
    families: { "sha1": SHA1, "sha384/512": SHA512 },
    present: /lithapp_lith_Crypto_sha256/,
    extraAbsent: /ed25519|p256|aes|chacha|poly1305|x25519|lithapp_lith_SecretKey_|lith_core[0-9a-z_]*6secret/i,
  },
  { pair: "cipher", families: { "aes256-gcm": /AES_256|aes_gcm_init_256|aes256/, "chacha20-poly1305": /chacha|poly1305/i }, present: SECRET_KEY },
  // ed25519 alone: no P-256 / ECDSA and no X25519 agreement (ed25519 itself uses SHA-512 and the curve25519 field code)
  { pair: "sign", families: { "p256/ecdsa": /p256|nistz|ecdsa|p384/i, "x25519": /X25519|x25519_scalar|x25519_public|agreement|Crypto_x25519/ }, present: SECRET_KEY },
  {
    pair: "compress",
    families: { "brotli": /brotli/i, "zstd": /zstd/i },
    present: /lithapp_lith_Compress_gzip_sync/,
  },
  // name selection: lith:crypto hash / createHash and the Web crypto.subtle.digest
  { pair: "hashname", families: { "sha1": SHA1, "sha384/512": SHA512 }, node: hashnameNode, extraAbsent: SECRET_KEY },
  { pair: "web-digest", families: { "sha1": SHA1, "sha384/512": SHA512 }, node: (name) => nodeRun(name), extraAbsent: SECRET_KEY },
];

// What Node prints: hashname-*.ts import lith:crypto, so the same digests come from node:crypto; web-digest-*.ts run in Node as is.
function hashnameNode(name) {
  const hex = (alg) => createHash(alg).update("abc").digest("hex");
  const algs = name === "hashname-one" ? ["sha256"] : ["sha1", "sha256", "sha384", "sha512"];
  return algs.map((alg) => `${hex(alg)} ${hex(alg)}\n`).join("");
}
function nodeRun(name) {
  return execFileSync(process.execPath, ["tests/prune/" + name + ".ts"], { cwd, encoding: "utf8", timeout: 15000 });
}

const sharedDir = mkdtempSync(join(tmpdir(), "lith-algorithm-prune-"));
after(() => rmSync(sharedDir, { recursive: true, force: true }));

const inflight = new Map();
function buildOnce(name, mode) {
  const key = `${name}.${mode}`;
  if (!inflight.has(key)) {
    inflight.set(key, (async () => {
      const bin = join(sharedDir, key);
      await buildProgramAsync(["tests/prune/" + name + ".ts", "--jobs", "2", ...(mode === "release" ? ["--release"] : []), "-o", bin], { cwd });
      const output = runProgram(bin, [], { cwd, timeout: 15000 });
      const { stdout: nmOut } = await execFileAsync("nm", [bin], { encoding: "utf8", maxBuffer: 64 << 20 });
      return { output, symbols: nmOut.split("\n"), bytes: statSync(bin).size };
    })());
  }
  return inflight.get(key);
}

const everyAlgorithm = Object.fromEntries([...pairs.map(({ pair }) => pair), "stream"].map((pair) =>
  [pair, bodyAsCase(readFileSync(join(cwd, "tests/prune", pair + "-all.ts"), "utf8"))]));
const all = {
  dev: caseBinary(everyAlgorithm, { args: ["--dev"] }),
  release: caseBinary(everyAlgorithm, { args: ["--release"] }),
};
const allSymbols = new Map();
function buildAll(pair, mode) {
  const output = all[mode].run(pair);
  const exe = all[mode].exe(pair);
  if (!allSymbols.has(exe)) allSymbols.set(exe, execFileSync("nm", [exe], { encoding: "utf8", maxBuffer: 64 << 20 }).split("\n"));
  return { output, symbols: allSymbols.get(exe) };
}

describe("algorithm pruning", { concurrency: availableParallelism() }, () => {
// One program of each mode first: the others find std in the cache and do not all compile it at once
before(() => Promise.allSettled(["dev", "release"].map((mode) => buildOnce("hash-one", mode))));
for (const { pair, families, node, present, extraAbsent } of pairs) {
  for (const mode of ["dev", "release"]) {
    test(`prune ${pair} (${mode})`, async (t) => {
      const one = await buildOnce(pair + "-one", mode);
      const all = buildAll(pair, mode);
      assert.ok(one.output.length > 0 && all.output.length > 0);
      if (node !== undefined) {
        assert.equal(one.output, node(pair + "-one"));
        assert.equal(all.output, node(pair + "-all"));
      }
      if (present) {
        assert.ok(one.symbols.some((line) => present.test(line)), `missing used symbol ${present} in ${pair}-one (${mode})`);
      }
      if (extraAbsent) {
        assert.deepEqual(one.symbols.filter((line) => extraAbsent.test(line)), [], `${pair}-one (${mode}) links forbidden cross-family symbol ${extraAbsent}`);
      }
      for (const [family, pattern] of Object.entries(families)) {
        const inOne = one.symbols.filter((line) => pattern.test(line));
        const inAll = all.symbols.filter((line) => pattern.test(line)).length;
        t.diagnostic(`${pair} ${mode} ${family}: one=${inOne.length} all=${inAll}`);
        assert.ok(inAll > 0, `${family}: the pattern matches nothing in ${pair}-all`);
        assert.deepEqual(inOne, [], `${pair}-one links ${family}`);
      }
    });
  }
}

test("release links regex and legacy decoding only for reachable operations", async () => {
  const plain = await buildOnce("hash-one", "release"); // TextEncoder only
  const events = await buildOnce("eventsource-one", "release");
  const used = await buildOnce("text-all", "release");
  assert.equal(events.output, "SyntaxError\n");
  assert.equal(used.output, "€ true\n");
  const legacy = /lithapp_lith_LegacyDecoder_decode$/;
  for (const pattern of [legacy, /lithrt_regex_create$/, /lithrt_regex_find$/]) {
    assert.ok(used.symbols.some(s => pattern.test(s)), String(pattern));
    assert.deepEqual(plain.symbols.filter(s => pattern.test(s)), []);
  }
  for (const program of [plain, events]) {
    assert.deepEqual(program.symbols.filter(s => /lithapp_lith_(?:Encoding_decoder|LegacyDecoder_decode)$|encoding_rs/.test(s)), []);
  }
  assert.deepEqual(plain.symbols.filter(s => /lithapp_lith_intl_/.test(s)), []);
});

// The gzip round trip must drop even the other flate constructors.
test("prune CompressionStream gzip (release)", async (t) => {
  const one = await buildOnce("stream-one", "release");
  const all = buildAll("stream", "release");
  assert.equal(one.output, "abc\n");
  assert.equal(all.output, "gzip abc\ndeflate abc\ndeflate-raw abc\nbrotli abc\nzstd abc\n");
  for (const pattern of [/brotli/i, /zstd/i, /lithapp_lith_compression_deflate$/, /lithapp_lith_compression_deflate_raw$/,
    /lithapp_lith_compression_inflate$/, /lithapp_lith_compression_inflate_raw$/]) {
    const hits = one.symbols.filter((line) => pattern.test(line));
    const retained = all.symbols.filter((line) => pattern.test(line)).length;
    t.diagnostic(`stream ${pattern}: one=${hits.length} all=${retained}`);
    assert.ok(retained > 0, `missing ${pattern} in stream-all`);
    assert.deepEqual(hits, []);
  }
});

test("hash-only program links no SecretKey runtime or pool", async (t) => {
  const hashRel = await buildOnce("hash-one", "release");
  const cipherRel = await buildOnce("cipher-one", "release");
  t.diagnostic(`release bytes: hash-one=${hashRel.bytes} cipher-one=${cipherRel.bytes}`);
  assert.deepEqual(hashRel.symbols.filter((line) => SECRET_KEY.test(line)), []);
  assert.ok(cipherRel.symbols.some((line) => SECRET_KEY.test(line)));
  assert.ok(hashRel.bytes < cipherRel.bytes, `hash-one (${hashRel.bytes}) must stay smaller than cipher-one (${cipherRel.bytes})`);
});
});
