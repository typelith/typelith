// `lith check` answered by a running `lith dev` (driver/commands/control.ts residentCheck).
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { runCli } from "../src/driver/cli.ts";
import { inspectCommand } from "../src/driver/commands/control.ts";
import { createNodeCliHost } from "../../host-node/src/cli-host.mjs";
import { lockRefused } from "../src/driver/commands/control.ts";

/** A CLI host in a worktree whose dev session answers `Lith.check` with `status` over types that are fine; its own front end does not start. */
function besideDev(t, status) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "resident-check-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const entry = join(dir, "main.ts");
  writeFileSync(join(dir, "package.json"), '{"name":"r","type":"module","main":"main.ts"}');
  writeFileSync(entry, "export {};");
  mkdirSync(join(dir, ".lith"));
  writeFileSync(join(dir, ".lith/dev.lock"), "");
  writeFileSync(join(dir, ".lith/dev.json"),
    JSON.stringify({ host: "127.0.0.1", port: 1, pid: process.pid, controlToken: "0".repeat(64) }));
  const host = createNodeCliHost();
  const seen = { asked: 0, compiled: 0, stderr: "" };
  host.cwd = () => dir;
  host.stdout = () => {};
  host.stderr = text => { seen.stderr += text; };
  host.openChecker = () => { seen.compiled++; throw new Error("own front end"); };
  host.watchSupport.library = () => "";
  host.watchSupport.acquireDevSession = () => { throw new Error("held by lith dev"); };
  host.control = { ...host.control, connect(_url, _timeout, open, message) {
    setImmediate(open);
    return { close() {}, send(text) {
      seen.asked++;
      const { id } = JSON.parse(text);
      setImmediate(() => message(JSON.stringify({ jsonrpc: "2.0", id, result: { entry, revision: 3, state: "ready", diagnostics: [], checked: { ok: true, diagnostics: [] }, ...status } })));
    } };
  } };
  return { seen, host, check: (...flags) => runCli(host, ["check", entry, "--jobs", "1", ...flags]) };
}

test("a second watch names the project, the watch that has it, and the ways out", t => {
  const { host } = besideDev(t, {});
  const root = host.cwd();
  const session = data => writeFileSync(join(root, ".lith/dev.json"), JSON.stringify(data));
  session({ pid: process.pid, entry: join(root, "other.ts") });
  const text = lockRefused(host.control, root, join(root, "app/main.ts"));
  for (const part of [root, `process ${process.pid}`, join(root, "other.ts"), "Stop it", `package.json in ${join(root, "app")}`]) assert.ok(text.includes(part), text);
  // The entry is in the directory of the package.json: there is no nearer place for another one
  assert.doesNotMatch(lockRefused(host.control, root, join(root, "main.ts")), /package\.json in/);
  // The file of a session that is gone, or not there yet, names nobody
  for (const stale of [{ pid: 2 ** 22 + 1, entry: "gone.ts" }, {}, null]) {
    session(stale);
    assert.match(lockRefused(host.control, root, join(root, "main.ts")), /starting|cannot be written/);
    assert.doesNotMatch(lockRefused(host.control, root, join(root, "main.ts")), /gone\.ts/);
  }
});

test("lith check beside lith dev takes the session's answer, and --no-cache compiles afresh", async t => {
  const { seen, check } = besideDev(t, {});
  assert.equal(await check(), 0);
  assert.deepEqual([seen.asked, seen.compiled], [1, 0]);
  assert.equal(await check("--no-cache"), 1, seen.stderr);
  assert.equal(seen.compiled, 1, "--no-cache did not start the front end");
  assert.equal(seen.asked, 1, "--no-cache asked the dev session");
});

test("a resident check still reads the project's archive stamp", async t => {
  const { seen, host, check } = besideDev(t, {});
  const root = host.cwd();
  host.toolchainOverrides = () => ({ prefix: root });
  writeFileSync(join(root, "package.json"), '{"lith":{"lib":"app.a"}}');
  writeFileSync(join(root, "app.a"), "");
  assert.equal(await check(), 0);
  writeFileSync(join(root, "app.a.stamp.json"), "{");
  assert.equal(await check(), 1);
  assert.match(seen.stderr, /app\.a\.stamp\.json/);
  assert.deepEqual([seen.asked, seen.compiled], [2, 0]);
});

test("lith check fails for the session's type errors only, not for its link or startup errors", async t => {
  const bad = { file: "main.ts", line: 1, col: 1, code: "TS2322", message: "bad", utf8Pos: 0, utf8End: 0 };
  const checked = { ok: false, diagnostics: [bad] };
  const types = besideDev(t, { state: "error", code: "compile", checked });
  assert.equal(await types.check(), 1);
  assert.match(types.seen.stderr, /error TS2322: bad/);
  for (const code of ["rebuild_failed", "startup_failed", "startup_exit", "runtime_exit", "link_failed"]) {
    assert.equal(await besideDev(t, { state: "error", code }).check(), 0, code);
    const both = besideDev(t, { state: "error", code, checked });
    assert.equal(await both.check(), 1, code + " after a type error");
    assert.match(both.seen.stderr, /error TS2322: bad/);
  }
});

test("lith check compiles by itself when the session cannot tell", async t => {
  const { seen, check } = besideDev(t, { state: "error", code: "compiler_failed", checked: undefined });
  assert.equal(await check(), 1, seen.stderr);
  assert.deepEqual([seen.asked, seen.compiled], [1, 1]);
});

test("lith check --watch beside lith dev watches what the session's round depended on", async t => {
  const inputs = { watchedFiles: ["/src/lib/a.ts"], missingCandidates: ["/src/new/b.ts"], missingCandidateDirs: ["/src"] };
  const { seen, host, check } = besideDev(t, { state: "error", code: "compile", checked: { ok: false, diagnostics: [] }, inputs });
  let dirs;
  host.watchSupport.changes = initial => {
    dirs = initial;
    const events = ["/src/unrelated.ts", "/src/lib/a.ts"];
    return { enqueue() {}, close() {}, drain: () => [], update: next => { dirs = next; }, [Symbol.asyncIterator]: () => ({
      next: async () => events.length ? { done: false, value: { path: events.shift(), kind: "update" } } : { done: true, value: undefined } }) };
  };
  assert.equal(await check("--watch"), 1);
  assert.ok(dirs.includes("/src/lib") && dirs.includes("/src"), dirs.join());
  assert.deepEqual([seen.asked, seen.compiled], [2, 0], "one round at the start, one for the tracked file");
});

test("check --watch retries the same missing import once per edit while another error remains", async t => {
  const inputs = { watchedFiles: [], missingCandidates: [], missingCandidateDirs: [] };
  const { seen, host, check } = besideDev(t, { state: "error", code: "compile", checked: { ok: false, diagnostics: [] }, inputs });
  const dir = host.cwd().replaceAll("\\", "/"), file = dir + "/value.ts";
  // A failed session keeps the unresolved edge alongside the live graph.
  inputs.missingCandidates.push(dir + "/value.js");
  inputs.missingCandidateDirs.push(dir);
  host.watchSupport.changes = () => ({
    close() {},
    update() {
      assert.ok(seen.asked <= 4, "retried without an edit");
      if (seen.asked === 1 || seen.asked === 3) writeFileSync(file, "export const value = 1;");
    },
    async *[Symbol.asyncIterator]() {
      assert.equal(seen.asked, 2);
      rmSync(file);
      yield { path: file, kind: "delete" };
    },
  });
  assert.equal(await check("--watch"), 1);
  assert.deepEqual([seen.asked, seen.compiled], [4, 0]);
});

test("a command waits ten minutes for a build of the session, and its own deadline runs before and after", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const turn = async () => { for (let i = 0; i < 4; i++) await new Promise(resolve => setImmediate(resolve)); };
  /** `lith inspect break` with a deadline of 1 s, waiting for the answer to its last request. */
  async function broken() {
    const { host } = besideDev(t, {});
    const run = { notes: [], end: undefined };
    let hear;
    const control = { ...host.control, note: text => run.notes.push(text), connect(_url, _timeout, open, message) {
      hear = packet => message(JSON.stringify({ jsonrpc: "2.0", ...packet }));
      setImmediate(open);
      return { close() {}, send(text) {
        const { id, method } = JSON.parse(text);
        if (method === "Debugger.enable") setImmediate(() => hear({ id, result: {} }));
        else run.reply = () => hear({ id, result: {} });
      } };
    } };
    inspectCommand(control, host.cwd(), host.watchSupport, ["break", "--exception", "uncaught"], 1000)
      .then(value => { run.end = { value }; }, error => { run.end = { error: error.message }; });
    while (!run.reply) await turn();
    return Object.assign(run, {
      says: state => hear({ method: "Lith.statusChanged", params: { state, revision: 1 } }),
      async after(ms) { t.mock.timers.tick(ms); await turn(); return run.end; },
    });
  }
  const lost = { error: "Inspector deadline exceeded" };
  const silent = await broken();
  assert.equal(await silent.after(999), undefined);
  assert.deepEqual(await silent.after(1), lost);

  const built = await broken();
  await built.after(900);
  built.says("building");
  assert.equal(await built.after(100_000), undefined, "a build that blocks the session");
  built.says("ready");
  assert.equal(await built.after(999), undefined);
  built.reply();
  assert.deepEqual(await built.after(0), { value: {} });
  assert.equal(built.notes.length, 1, "the person hears once what the command waits for");

  const after = await broken();
  after.says("building");
  after.says("ready");
  assert.deepEqual(await after.after(1000), lost, "no answer after the build");

  const stuck = await broken();
  stuck.says("building");
  assert.equal(await stuck.after(300_000), undefined);
  stuck.says("building"); // another save does not start the limit again
  assert.equal(await stuck.after(299_999), undefined);
  assert.deepEqual(await stuck.after(1), { error: "The dev session has been building for 10 minutes" });
});

test("lith check beside a lith dev that answers with an error says so and checks here", async t => {
  const { seen, host, check } = besideDev(t, {});
  host.control = { ...host.control, connect(_url, _timeout, open, message) {
    setImmediate(open);
    return { close() {}, send(text) {
      const { id } = JSON.parse(text);
      setImmediate(() => message(JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32000, message: "request timed out" } })));
    } };
  } };
  assert.equal(await check(), 1);
  assert.equal(seen.compiled, 1, "the front end of this process did not start");
  assert.match(seen.stderr, /did not answer, checking here: .*request timed out/);
});
