import test, { after } from "node:test";
import assert from "node:assert/strict";
import { hash as reference } from "node:crypto";
import { pathToFileURL } from "node:url";
import { lith } from "@typelith/web/vite";
import { eraseTypes } from "../../i18n/compiler/syntax.ts";
import { createHash, hash, randomBytes, randomInt, timingSafeEqual } from "../src/modules/crypto.ts";

const plugin = lith();
after(() => plugin.closeBundle());
function errors(code, file = "example.ts") {
  const messages = [];
  plugin.transform.call({ error(message) { messages.push(message); } }, code, file);
  assert.equal(messages.length, 1, "one diagnostic for the module");
  return messages[0];
}

test("pre plugin resolves exactly the browser modules and checks their real exports", async () => {
  assert.equal(plugin.enforce, "pre");
  assert.equal(plugin.config().optimizeDeps.noDiscovery, true);
  for (const spec of ["lith:path", "lith:encoding", "lith:crypto"]) {
    const file = plugin.resolveId(spec);
    const keys = Object.keys(await import(pathToFileURL(file).href));
    assert.ok(keys.length);
    assert.equal(plugin.transform('export { ' + keys.join(", ") + ' } from "' + spec + '";', "app.ts"), null);
  }
  assert.match(plugin.resolveId("lith:serde"), /serde\.ts$/);
  for (const id of ["./local", "#db/app", "lith:fs", "lith:internal:system", "lith:../path"]) {
    assert.equal(plugin.resolveId(id), null);
  }
});

test("locations identify original names, not aliases, in a single dependency error", () => {
  const source = `// import "lith:fake"
import { readFileSync as read } from "lith:fs";
export { missing as make, type Codec } from "lith:serde";
import fallback from "lith:path";
import * as fs from "lith:fs";
fs.writeFileSync("a", "b");`;
  assert.equal(errors(source, "/node_modules/dep/src.mts?v=1"), `/node_modules/dep/src.mts:2:10: lith:fs readFileSync does not work in a browser
/node_modules/dep/src.mts:3:10: lith:serde missing does not work in a browser
/node_modules/dep/src.mts:4:8: lith:path default does not work in a browser
/node_modules/dep/src.mts:6:4: lith:fs writeFileSync does not work in a browser`);
});

test("type references vanish before resolution, including inline-only lists under verbatimModuleSyntax", () => {
  const file = "consumer.ts";
  const code = `import type * as q from "#db/app";
import { type Entry } from "#db/app";
import { type Codec } from "lith:serde";
export type { Format } from "lith:serde";
export { type User } from "#db/app";
import { hash, type Algorithm, type SecretKey } from "lith:crypto";
type T = [q.User, Entry, Codec, SecretKey, typeof import("lith:fs")];
export const digest = hash("sha256", "abc");`;
  const output = plugin.transform(code, file);
  const js = eraseTypes(file, output?.code ?? code);
  assert.equal(js.problem, undefined);
  assert.doesNotMatch(js.code, /#db|serde|lith:fs|Algorithm|SecretKey/);
  assert.match(js.code, /lith:crypto/);
  assert.equal(plugin.transform('import { codec, type Codec, decode, encode, safeDecode } from "lith:serde";', file), null);
  assert.equal(plugin.transform('export { json, json5, cbor, yaml, toml, dotenv, codec as make } from "lith:serde";', file), null);
});

test("star, side effects, default, internal and literal dynamic imports", () => {
  for (const code of [
    'import "lith:fs"', 'import * as fs from "lith:fs"', 'export * from "lith:fs"',
    'export { default } from "lith:fs"', 'await import("lith:fs")', 'import(`lith:fs`)',
  ]) assert.match(errors(code, "dep.mjs"), /dep.mjs:1:\d+: lith:fs/);
  assert.match(errors('import { X } from "lith:internal:system"'), /lith:internal:system X/);
  assert.match(errors('export * as p from "lith:path"'), /namespace passed as a value/);
  assert.equal(plugin.transform('export * from "lith:path"; import("lith:crypto");', "app.js"), null);
});

test("namespace reads, destructuring, escaping and shadowing", () => {
  const head = 'import * as p from "lith:path";\n';
  assert.match(errors(head + 'p["resolve"]("/")'), /:2:3: lith:path resolve /);
  assert.match(errors(head + 'p.win32.relative("a", "b")'), /lith:path win32.relative /);
  assert.match(errors('import {posix} from "lith:path"; posix.resolve(".")'), /lith:path posix.resolve /);
  assert.match(errors(head + 'const { fileURLToPath: f } = p;'), /lith:path fileURLToPath /);
  for (const use of ["send(p)", "export { p as other }", "p[key]", "const other = {p}"]) {
    assert.match(errors(head + use), /lith:path namespace passed as a value/);
  }
  assert.equal(plugin.transform(head + `
    function f(p) { p.resolve(); }
    const obj = {p: true};
    const { join: j } = p;
    type Path = typeof p;
    p.win32.join("a", "b"); p["normalize"]("x"); obj.p;
  `, "app.tsx"), null);
});

test("literal algorithms are diagnosed at the call, computed names keep the native error", () => {
  const msg = errors(`import { createHash as make } from "lith:crypto";
make("SHA-512" as const);
import * as c from "lith:crypto";
c.hash(\`sha1\`, "abc");
const { createHash: h } = c;
h("md5");`);
  assert.match(msg, /:2:6: lith:crypto createHash "SHA-512"/);
  assert.match(msg, /:4:8: lith:crypto hash "sha1"/);
  assert.match(msg, /:6:3: lith:crypto createHash "md5"/);
  assert.match(errors('import * as c from "lith:crypto"; const sum = c.hash; sum("md5", "")'), /hash "md5"/);
  assert.equal(plugin.transform(`import {hash as h} from "lith:crypto";
    h(algorithm, "a"); h("SHA-256", "abc"); function f(h) { h("sha1"); }`, "app.ts"), null);
  for (const call of [createHash, hash]) assert.throws(() => call("sha1", ""), { message: "Digest method not supported" });
});

test("dynamic imports check the namespace or each requested member", () => {
  for (const code of [
    '(await import("lith:crypto")).hmac()',
    'const { hmac: h } = await import("lith:crypto")',
    'async function f() { const c = await import("lith:crypto"); c.hmac() }',
    'import("lith:crypto").then(c => c.hmac())',
    'import("lith:crypto").then(({hmac}) => hmac())',
  ]) assert.match(errors(code), /lith:crypto hmac /);
  assert.match(errors('import { SecretKey } from "lith:crypto"'), /lith:crypto SecretKey does not work in a browser/);
  assert.match(errors('const {hash} = await import("lith:crypto"); hash("sha512", "")'), /hash "sha512"/);
  assert.match(errors('send(await import("lith:path"))'), /namespace passed as a value/);
  assert.match(errors('export const ns = await import("lith:path")'), /namespace passed as a value/);
  assert.equal(plugin.transform('(await import("lith:path")).join("a","b")', "app.ts"), null);
});

test("dev server recovers on the next save without restarting", () => {
  const id = "/src/live.ts";
  const ctx = { error(message) { throw new Error(message); } };
  assert.throws(() => plugin.transform.call(ctx, 'import { decode } from "lith:encoding"', id), /live.ts:1:10: lith:encoding decode/);
  assert.equal(plugin.transform.call(ctx, 'import { TextLineStream } from "lith:encoding"', id), null);
  assert.equal(plugin.transform.call(ctx, 'export const answer = 42', id), null);
});

test("UTF-8 chunk boundary, finalization, random range and equal-length requirements", () => {
  const input = "x".repeat(4095) + "😀" + "a".repeat(4094) + "\ud800";
  const h = createHash("sha256").update(input);
  assert.equal(h.digest("hex"), reference("sha256", input));
  for (const syscall of ["digest", "update"]) {
    assert.throws(() => h[syscall](""), { code: "ERR_CRYPTO_HASH_FINALIZED", syscall, message: "Digest already called" });
  }
  assert.throws(() => timingSafeEqual(new Uint8Array(0), new Uint8Array(1)), RangeError);
  assert.throws(() => randomInt(1, 1), RangeError);
  assert.throws(() => randomInt(2 ** 48 + 1), RangeError);
  assert.throws(() => randomBytes(-1), RangeError);
});
