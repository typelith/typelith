import "../src/ts-loader.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
// @requires-archives
import { runCli } from "../../compiler/src/driver/cli.ts";
import { createNodeCliHost } from "../src/cli-host.mjs";

const schema = JSON.parse(readFileSync(new URL("../../compiler/src/driver/commands/output.schema.json", import.meta.url), "utf8"));
const TYPES = { object: v => typeof v === "object" && v !== null && !Array.isArray(v), array: Array.isArray, integer: Number.isInteger,
  string: v => typeof v === "string", number: v => typeof v === "number", boolean: v => typeof v === "boolean" };
/** Whether `v` meets `s`, for the keywords that output.schema.json uses. */
function meets(s, v) {
  if (typeof s === "boolean") return s;
  const own = TYPES.object(v) ? v : {};
  return Object.entries(s).every(([keyword, x]) => {
    switch (keyword) {
      case "$schema": case "title": case "description": case "$defs": return true;
      case "$ref": return meets(schema.$defs[x.slice("#/$defs/".length)], v);
      case "type": return [x].flat().some(t => TYPES[t](v));
      case "const": return v === x;
      case "enum": return x.includes(v);
      case "minimum": return typeof v !== "number" || v >= x;
      case "required": return x.every(k => k in own);
      case "properties": return Object.entries(x).every(([k, p]) => !(k in own) || meets(p, own[k]));
      case "additionalProperties": return x !== false || Object.keys(own).every(k => k in s.properties);
      case "items": return !Array.isArray(v) || v.every(item => meets(x, item));
      case "not": return !meets(x, v);
      case "oneOf": return x.filter(p => meets(p, v)).length === 1;
      default: throw new Error("schema keyword " + keyword);
    }
  });
}

function project(t) {
  const cwd = mkdtempSync(join(tmpdir(), "lith-commands-"));
  // `lith inspect` looks for a session in every directory above, up to a repository: other lanes share the temporary directory
  mkdirSync(join(cwd, ".git"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const host = createNodeCliHost();
  host.cwd = () => cwd;
  host.resolvePath = file => resolve(cwd, file);
  return { cwd, host, async run(command, status, ...args) {
    let out = "", err = "";
    host.stdout = text => { out += text; };
    host.stderr = text => { err += text; };
    assert.equal(await runCli(host, [command, "--json", ...args]), status, err + out);
    const packet = JSON.parse(out);
    assert.equal(packet.status, status);
    assert.equal(packet.command, command);
    assert.equal(packet.schemaVersion, 1);
    assert.ok(meets(schema, packet), "not in output.schema.json: " + out);
    return packet;
  } };
}

test("CLI routing preserves help, editor launch, errors and plugin argument boundaries", async t => {
  const { cwd, run } = project(t);
  assert.match((await run("bindgen", 0, "--help")).result.stdout, /bindgen ir/);
  // The usage text, whatever command it is asked of
  for (const command of ["help", "--help"]) assert.match((await run(command, 0)).result.usage, /lith build/);
  for (const command of ["init", "cache", "test", "build", "inspect"]) assert.match((await run(command, 0, "--help")).result.usage, /lith build/);
  assert.equal((await run("explain", 0, "TSS1064")).result.code, "TSS1064");
  assert.equal((await run("inspect", 2, "status")).error.code, "LITH-CLI");
  assert.equal((await run("build", 2, "absent.ts")).error.code, "LITH-CLI");
  const init = await run("init", 0, "--template", "cli");
  assert.ok(init.result.files.includes(".vscode/launch.json"));
  const path = join(cwd, ".vscode/launch.json");
  const initial = readFileSync(path, "utf8");
  assert.equal(JSON.parse(initial).configurations[0].type, "pwa-node");
  await run("init", 1);
  assert.equal(readFileSync(path, "utf8"), initial);
});

test("entry inference, inherited paths, diagnostics and JSON child stdout", { timeout: 180000 }, async t => {
  const { cwd, host, run } = project(t);
  writeFileSync(join(cwd, "package.json"), JSON.stringify({ name: "example", type: "module", main: "app.ts" }));
  writeFileSync(join(cwd, "tsconfig.json"), JSON.stringify({ extends: host.baseTsconfig,
    compilerOptions: { paths: { helper: ["./helper.ts"] } }, include: ["*.ts"] }));
  writeFileSync(join(cwd, "excluded.ts"), "this is invalid");
  writeFileSync(join(cwd, "helper.ts"), "export const answer = 42;");
  const entry = join(cwd, "app.ts");
  writeFileSync(entry, "const bad: number = 'wrong';");
  const checked = await run("check", 1, "--jobs", "2");
  assert.ok(checked.result, JSON.stringify(checked.error));
  const [d] = checked.result.diagnostics;
  assert.equal(d.code, "TS2322");
  assert.equal(d.span.line, 1);
  assert.ok(d.span.endCol > d.span.col);
  writeFileSync(entry, 'import { answer } from "helper"; import { argv } from "lith:process"; console.log(answer, argv[2]);');
  await run("check", 0, "--jobs", "2");
  const build = await run("build", 0, "--jobs", "2");
  assert.equal(build.result.output, join(cwd, "dist/example"));
  const child = await run("run", 0, "--jobs", "2", "--", "--json");
  assert.equal(child.result.stdout.trim(), "42 --json");
});

test("a LITH_LIBLLVM that is not there is an error, not a search elsewhere", async () => {
  const { findLibLlvm } = await import("../src/libllvm.mjs");
  assert.throws(() => findLibLlvm({ LITH_LIBLLVM: "/nowhere/libLLVM.so" }), /LITH_LIBLLVM=\/nowhere\/libLLVM\.so does not exist/);
});

test("Ctrl-C at a terminal is the program's own; the driver does not send it a second one", { skip: process.platform === "win32" }, async t => {
  const tty = process.stderr.isTTY;
  t.after(() => { process.stderr.isTTY = tty; });
  process.stderr.isTTY = true;
  const program = createNodeCliHost().start(process.execPath, ["-e", "setTimeout(() => {}, 30000)"]);
  program.kill("SIGINT");
  program.kill("SIGTERM");
  assert.equal(await program.exited, 128 + 15);
});
