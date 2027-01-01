// tools/ci/npm-names.mjs with a registry and an `npm` of its own: nothing here reaches npmjs.org
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { appendFileSync, chmodSync, mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { npmSet } from "../build/npm-set.mjs";

const root = resolve(import.meta.dirname, "../.."), names = npmSet(root).map(p => p.name);
const NPM = `#!/usr/bin/env node
const fs = require("node:fs"), args = process.argv.slice(2), state = process.env.FAKE_NPM, [command, sub, name] = args;
const say = text => fs.appendFileSync(state, text + "\\n");
if (command === "--version") console.log(process.env.FAKE_VERSION ?? "11.20.0");
else if (command === "whoami") { if (process.env.FAKE_OUT) process.exit(1); console.log("somebody"); }
else if (command === "publish") { const p = JSON.parse(fs.readFileSync("package.json")); if (p.name === process.env.FAKE_FAIL) process.exit(1); say("publish " + p.name + " " + p.version + " " + args.slice(1, 3).join(" ") + " " + fs.readdirSync(".").sort()); }
else if (command === "trust" && sub === "list") {
  if (process.env.FAKE_EXPIRED && !fs.existsSync(state + "-confirmed")) { console.error("npm error code EOTP"); process.exit(1); }
  const set = fs.readFileSync(state, "utf8").includes("trust " + name + " "); console.log(set ? '[{"repository":"typelith/typelith","file":"main.yml"}]' : "[]"); }
else if (command === "trust") {
  fs.writeFileSync(state + "-confirmed", "");
  if (fs.readFileSync(state, "utf8").includes("trust " + name + " ")) { console.error("npm error code E409"); process.exit(1); }
  say("trust " + name + " " + args.slice(3, -2).join(" "));
}
`;

/** `late`: how often the registry still says that a published name does not exist. */
async function world(t, late = 0) {
  const dir = mkdtempDisposableSync(join(tmpdir(), "npm-names-")), state = join(dir.path, "state");
  writeFileSync(state, ""); writeFileSync(join(dir.path, "npm"), NPM); chmodSync(join(dir.path, "npm"), 0o755);
  const said = () => readFileSync(state, "utf8").split("\n").filter(Boolean);
  const asked = new Map();
  const server = createServer((request, response) => {
    const name = decodeURIComponent(request.url.slice(1));
    const taken = said().some(line => line.startsWith(`publish ${name} `));
    if (taken) asked.set(name, (asked.get(name) ?? 0) + 1);
    response.writeHead(asked.get(name) > late ? 200 : 404).end(JSON.stringify({ name, "dist-tags": { latest: "0.0.0" }, versions: { "0.0.0": {} } }));
  }).listen(0, "127.0.0.1");
  await new Promise(done => server.once("listening", done));
  t.after(() => { server.close(); dir[Symbol.dispose](); });
  const run = (args, answers = "", env = {}) => new Promise(done => {
    const child = spawn(process.execPath, [join(root, "tools/ci/npm-names.mjs"), ...args], { stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, ...env,
      PATH: dir.path + delimiter + process.env.PATH, FAKE_NPM: state, NPM_NAMES_REGISTRY: `http://127.0.0.1:${server.address().port}/`, NPM_NAMES_PAUSE: "0" } });
    let out = "", left = [...answers];
    const read = data => { out += data; if (/\[y\/N\] $/.test(out) && left.length) child.stdin.write(left.shift() + "\n"); };
    child.stdout.on("data", read); child.stderr.on("data", read);
    child.on("exit", code => done({ code, out }));
  });
  return { run, said, add: line => appendFileSync(state, line + "\n") };
}

test("without --go it only reads", async t => {
  const { run, said } = await world(t), { code, out } = await run([]);
  assert.equal(code, 0, out);
  assert.match(out, new RegExp(`${names.length} packages, ${names.length} of them do not exist`));
  assert.match(out, /Nothing was changed/);
  assert.deepEqual(said(), []);
});

test("it publishes an empty version of what is missing, sets the permissions, and a second run finds nothing to do", async t => {
  const { run, said, add } = await world(t);
  add(`publish ${names[0]} 0.0.0 there before`);
  const first = await run(["--go"], "yy");
  assert.equal(first.code, 0, first.out);
  assert.deepEqual(said().slice(1), [
    ...names.slice(1).map(name => `publish ${name} 0.0.0 --access public README.md,package.json`),
    ...names.map(name => `trust ${name} --repository typelith/typelith --file main.yml --allow-publish --yes`),
  ]);
  const before = said(), second = await run(["--go"], "y"); // only the second question is left
  assert.equal(second.code, 0, second.out);
  assert.equal(second.out.match(/already set/g).length, names.length);
  assert.deepEqual(said(), before);
});

test("a no changes nothing, a failure is named and the others go on", async t => {
  const { run, said } = await world(t);
  const no = await run(["--go"], "nn");
  assert.equal(no.code, 0, no.out);
  assert.deepEqual(said(), []);
  const failing = await run(["--go"], "yy", { FAKE_FAIL: names[1] });
  assert.equal(failing.code, 1);
  assert.match(failing.out, new RegExp(`Not done:\\n  ${names[1]}: not published\\nRun the script again`));
  assert.equal(said().filter(line => line.startsWith("trust")).length, names.length - 1);
});

test("an expired second factor hides no permission that is there", async t => {
  const { run, said, add } = await world(t);
  for (const name of names) add(`publish ${name} 0.0.0 there before`);
  for (const name of names.slice(0, 2)) add(`trust ${name} set before`);
  const { code, out } = await run(["--go"], "y", { FAKE_EXPIRED: "1" });
  assert.equal(code, 0, out);
  assert.match(out, /EOTP[^]*E409/);
  assert.deepEqual(said().filter(line => line.startsWith("trust")).map(line => line.split(" ")[1]), names);
});

test("a name that npm does not show yet is waited for, and named when it takes too long", async t => {
  const soon = await world(t, 1), { code, out } = await soon.run(["--go"], "yy", { NPM_NAMES_PATIENCE: "60000", NPM_NAMES_EVERY: "1" });
  assert.equal(code, 0, out);
  assert.equal(out.match(/waiting until npm shows/g).length, names.length);
  assert.equal(soon.said().filter(line => line.startsWith("trust")).length, names.length);
  const never = await (await world(t, Infinity)).run(["--go"], "yy", { NPM_NAMES_PATIENCE: "1", NPM_NAMES_EVERY: "1" });
  assert.equal(never.code, 1);
  assert.match(never.out, new RegExp(`Not done:\\n  ${names[0]}: npm does not show it yet`));
  assert.doesNotMatch(never.out, /does not exist\n/);
});

test("an old npm and a missing login are said before anything happens", async t => {
  const { run, said } = await world(t);
  assert.match((await run(["--go"], "", { FAKE_VERSION: "11.9.0" })).out, /install npm 11\.15\.0 or newer/);
  assert.match((await run(["--go"], "", { FAKE_OUT: "1" })).out, /npm login/);
  assert.deepEqual(said(), []);
});
