// crypto.subtle against Node in both directions: what one makes (keys in every format, signatures, ciphertexts), the
// other reads. tests/webcrypto/interop.ts runs unchanged on both.
import { after, describe, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { availableParallelism } from "node:os";
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { buildProgramAsync } from "./support/build-program.mjs";

const cwd = fileURLToPath(new URL("../../../", import.meta.url));
const source = readFileSync(join(cwd, "tests/webcrypto/interop.ts"), "utf8");
const dir = mkdtempSync(join(tmpdir(), "lith-subtle-"));
after(() => rmSync(dir, { recursive: true, force: true }));
const options = { cwd, encoding: "utf8", timeout: 300000, maxBuffer: 16 << 20 };

const build = (file, bin) => buildProgramAsync([file, "--release", "--jobs", "2", "-o", bin], { cwd });

// Why each is left out:. The program asks for each in several ways, all wrong in more than the name.
const unsupported = join(dir, "unsupported");
let refused;
// Each case is mostly its own build, and a release build keeps about one core busy
describe("webcrypto", { concurrency: availableParallelism() }, () => {
const generating = (name) => `Generating ${name} keys is not supported; importKey takes an existing key`;
for (const [name, message] of [...["RSA-OAEP", "AES-CBC", "AES-CTR", "ECDH", "X25519"].map((name) => [name, "Unsupported algorithm: " + name]),
  ...["RSASSA-PKCS1-v1_5", "RSA-PSS"].map((name) => [name, generating(name)])])
  test(name + (message.startsWith("Gen") ? " key generation" : "") + " is a NotSupportedError that names it", async () => {
    await (refused ??= build("tests/webcrypto/unsupported.ts", unsupported));
    const line = execFileSync(unsupported, [], options).split("\n").find((text) => text.startsWith(name + " | "));
    assert.equal(line, name + " | NotSupportedError: " + message);
  });

test("no error, uncaught error or printed key shows the bytes of a key", async () => {
  const bin = join(dir, "secrets"), secret = Buffer.from("Typelith-secret-0123456789abcdef");
  await build("tests/webcrypto/secrets.ts", bin);
  const { status, stdout, stderr } = spawnSync(bin, [], options), text = stdout + stderr;
  assert.equal(status, 1, "the last error is not caught");
  assert.match(stderr, /DataError/);
  assert.match(stdout, /\nend\n$/);
  assert.doesNotMatch(stdout, /ACCEPTED/);
  assert.ok(stdout.split("\n").length > 40);
  // Any eight bytes of it, as text, hex, base64 at each alignment, or numbers.
  for (let at = 0; at + 8 <= secret.length; at++) {
    const part = secret.subarray(at, at + 8);
    for (const form of [part.toString(), part.toString("hex"), part.toString("base64url").slice(0, 10), [...part].join(","), [...part].join(", ")])
      assert.ok(!text.toLowerCase().includes(form.toLowerCase()), "the output holds part of the key: byte " + at);
  }
});

test("keys, signatures and ciphertexts cross between Lith and Node", async () => {
  const rsa = generateKeyPairSync("rsa", { modulusLength: 2048, publicKeyEncoding: { type: "spki", format: "der" }, privateKeyEncoding: { type: "pkcs8", format: "der" } });
  /** The program with the other side's artifacts written into it. */
  const program = (given) => {
    const file = join(dir, "interop" + count++ + ".ts");
    writeFileSync(file, source.replace('RSA_PUBLIC: string = ""', `RSA_PUBLIC: string = "${rsa.publicKey.toString("hex")}"`)
      .replace('RSA_PRIVATE: string = ""', `RSA_PRIVATE: string = "${rsa.privateKey.toString("hex")}"`).replace('GIVEN: string = ""', () => "GIVEN: string = " + JSON.stringify(given)));
    return file;
  };
  let count = 0;
  const node = (given = "") => execFileSync(process.execPath, ["--no-warnings", program(given)], options);
  const lith = async (given = "") => {
    const file = program(given), bin = file.slice(0, -3);
    await build(file, bin);
    return execFileSync(bin, [], options);
  };
  const fromNode = node().trim(), fromLith = (await lith()).trim();
  const reference = node(fromNode);
  assert.equal(reference.trim().split("\n").length, 11);
  assert.ok(!/ (?:no error)/.test(reference));
  assert.equal(await lith(fromNode), reference, "Lith reads what Node made");
  assert.equal(node(fromLith), reference, "Node reads what Lith made");
});

test("errors, their order and the sizes of inputs are Node's", async () => {
  const file = "tests/webcrypto/errors.ts", bin = join(dir, "errors");
  await build(file, bin);
  assert.equal(execFileSync(bin, [], options), execFileSync(process.execPath, ["--no-warnings", file], options));
});

// generate.mjs (Wycheproof) and generate-subtle.mjs (WPT) in tests/wpt/webcrypto write these
const vectors = readdirSync(join(cwd, "tests/webcrypto")).filter((name) => /^(?:wyche|wpt)-.*\.ts$/.test(name));
assert.ok(vectors.length > 0);
for (const name of vectors) {
  test(name + " gives the published answers", async () => {
    const bin = join(dir, name.slice(0, -3)), file = "tests/webcrypto/" + name;
    await build(file, bin);
    assert.equal(execFileSync(bin, [], options), readFileSync(join(cwd, file.replace(/ts$/, "expected")), "utf8"));
  });
}
});
