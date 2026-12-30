#!/usr/bin/env node
// Once for each npm package, by a person: gives a new package its name and lets the continuous integration publish it.
//
//   node tools/ci/npm-names.mjs        only says what is missing; changes nothing and needs no login
//   node tools/ci/npm-names.mjs --go   does it, after a question before each part
//
// npm accepts a trusted publisher only for a package that exists, so a new one gets an empty version 0.0.0 first. Then
// .github/workflows/main.yml of the repository may publish it, without a token. This script writes no token anywhere and asks for none: it
// calls `npm`, which uses your login and asks for the second factor itself. It can be run again: what is done is left alone.
import { spawnSync } from "node:child_process";
import { mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { npmSet } from "../build/npm-set.mjs";

const REPOSITORY = "typelith/typelith", WORKFLOW = "main.yml", NPM = "11.15.0";
const REGISTRY = "https://registry.npmjs.org/";
const args = process.argv.slice(2), go = args[0] === "--go";
if (args.length > 1 || (args.length && !go)) throw Error("usage: node tools/ci/npm-names.mjs [--go]");

const npm = (args, cwd) => spawnSync("npm", [...args, "--registry", process.env.NPM_NAMES_REGISTRY ?? REGISTRY], { cwd, encoding: "utf8", stdio: ["inherit", "pipe", "inherit"], shell: process.platform === "win32" });
/** Its questions and what it says go to the terminal. */
const shown = (args, cwd) => spawnSync("npm", [...args, "--registry", process.env.NPM_NAMES_REGISTRY ?? REGISTRY], { cwd, stdio: "inherit", shell: process.platform === "win32" }).status === 0;
const older = (a, b) => a.localeCompare(b, "en", { numeric: true }) < 0;

const names = npmSet(resolve(import.meta.dirname, "../..")).map(p => p.name);
async function exists(name) {
  const answer = await fetch((process.env.NPM_NAMES_REGISTRY ?? REGISTRY) + name.replace("/", "%2f"), { headers: { accept: "application/vnd.npm.install-v1+json" } });
  if (answer.status !== 200 && answer.status !== 404) throw Error(`${name}: HTTP ${answer.status}`);
  return answer.status === 200;
}
const missing = [];
for (const name of names) {
  const there = await exists(name);
  if (!there) missing.push(name);
  console.log(`${there ? "exists  " : "missing "} ${name}`);
}
console.log(`\n${names.length} packages, ${missing.length} of them do not exist at npm yet.`);
if (!go) {
  console.log(`\nNothing was changed. With --go this script:
  1. publishes an empty version 0.0.0 of the missing ones, public, from your account;
  2. allows ${WORKFLOW} of github.com/${REPOSITORY} to publish each of the ${names.length} packages, where that is not set yet.
You need npm ${NPM} or newer, \`npm login\`, two-factor authentication, and the right to publish in both scopes.
npm says that such a permission ends when nothing is published with it within 2 days: run it shortly before the merge.`);
  process.exit(0);
}

const version = npm(["--version"]).stdout.trim();
if (older(version, NPM)) throw Error(`npm ${version} has no \`npm trust\` for this: install npm ${NPM} or newer (npm install --global npm@latest)`);
const who = npm(["whoami"]);
if (who.status !== 0) throw Error("not logged in: run `npm login` first");
const terminal = createInterface({ input: process.stdin, output: process.stdout });
const agreed = async question => /^y(es)?$/i.test((await terminal.question(`\n${question} [y/N] `)).trim());
const failed = [];
console.log(`\nYou are ${who.stdout.trim()} at npm.`);

if (missing.length && await agreed(`Part 1: publish an empty 0.0.0 of ${missing.length} packages? A name cannot be given back later.\n  ${missing.join("\n  ")}\n`)) {
  for (const name of missing) {
    using dir = mkdtempDisposableSync(join(tmpdir(), "npm-name-"));
    writeFileSync(join(dir.path, "package.json"), JSON.stringify({ name, version: "0.0.0", license: "MPL-2.0", description: "Reserved for Typelith; the first version follows",
      repository: { type: "git", url: `git+https://github.com/${REPOSITORY}.git` } }, null, 2));
    writeFileSync(join(dir.path, "README.md"), `# ${name}\n\nThis version is empty. It holds the name until the first one is published from https://github.com/${REPOSITORY}.\n`);
    console.log(`\n${name}`);
    if (!shown(["publish", "--access", "public"], dir.path)) failed.push(name + ": not published");
  }
}

const ready = names.filter(name => !missing.includes(name) || !failed.some(f => f.startsWith(name + ":")));
if (await agreed(`Part 2: allow ${WORKFLOW} of github.com/${REPOSITORY} to publish ${ready.length} packages?\nAt the first question npm offers to skip the second factor for 5 minutes; that is enough for all.\n`)) {
  for (const name of ready) {
    if (!await exists(name)) { failed.push(name + ": does not exist"); continue; }
    const list = npm(["trust", "list", name, "--json"]);
    if (list.status === 0 && list.stdout.includes(REPOSITORY) && list.stdout.includes(WORKFLOW)) { console.log(`already set  ${name}`); continue; }
    console.log(`\n${name}`);
    if (!shown(["trust", "github", name, "--repository", REPOSITORY, "--file", WORKFLOW, "--allow-publish", "--yes"])) failed.push(name + ": no permission set");
    await sleep(Number(process.env.NPM_NAMES_PAUSE ?? 2000)); // npm asks for a pause between these calls
  }
}
terminal.close();
if (failed.length) { console.error("\nNot done:\n  " + failed.join("\n  ") + "\nRun the script again."); process.exit(1); }
console.log("\nDone.");
