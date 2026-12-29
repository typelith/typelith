// lith:storage keeps the user's data: the same scenarios run natively (dev and release) and on the Node host.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { linkSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { caseBinary } from "../../compiler/test/support/case-binary.mjs";

const QUOTA = 5242880;
const scenarios = {
  // The file is the one named when the call was made, wherever the program goes afterwards.
  "chdir": `
    await persistLocalStorage("settings.json");
    chdir("../b");
    localStorage.setItem("new", "1");
    await flushLocalStorage();`,
  "chdir-while-loading": `
    const loading = persistLocalStorage("settings.json");
    chdir("../b");
    await loading;
    console.log(localStorage.getItem("from"));
    localStorage.setItem("new", "1");
    await flushLocalStorage();`,
  // Together they exceed the quota: the call fails, and nothing is lost or bound.
  "over-quota": `
    localStorage.setItem("x", "mine");
    try { await persistLocalStorage("full.json"); console.log("no error"); }
    catch (e) { console.log((e as DOMException).name); }
    console.log(localStorage.length, localStorage.getItem("x"));
    localStorage.setItem("y", "2");
    await flushLocalStorage();
    await persistLocalStorage("settings.json");
    console.log(localStorage.getItem("from"), localStorage.getItem("x"), localStorage.getItem("y"));
    await flushLocalStorage();`,
  // The value in memory replaces the big one in the file, so the total is small.
  "override-shrinks": `
    localStorage.setItem("k", "small");
    localStorage.setItem("other", "1");
    await persistLocalStorage("full.json");
    console.log(localStorage.length, localStorage.getItem("k"), localStorage.getItem("other"));
    await flushLocalStorage();`,
  // A write that fails is the caller's to know: flush rejects, and tries again when asked again.
  // A directory in the file's place makes the real write-back fail: nothing can be renamed over it.
  "flush-fails": `
    await persistLocalStorage("settings.json");
    renameSync("settings.json", "kept.json");
    mkdirSync("settings.json");
    localStorage.setItem("new", "1");
    for (let i = 0; i < 2; i++) {
      try { await flushLocalStorage(); console.log("flushed"); }
      catch (e) { console.log((e as { code?: string }).code); }
    }
    rmdirSync("settings.json");
    await flushLocalStorage();
    console.log("flushed");`,
  "recover-only": `
    await persistLocalStorage("damaged.json");
    console.log(localStorage.length);`,
  // One value is not a string: none of the file is used.
  "mixed-damage": `
    localStorage.setItem("x", "mine");
    await persistLocalStorage("damaged.json");
    console.log(localStorage.length, localStorage.getItem("a"), localStorage.getItem("x"));
    await flushLocalStorage();`,
};
const program = (body, storage, process, fs) => `import { persistLocalStorage, flushLocalStorage } from ${JSON.stringify(storage)};
import { chdir } from ${JSON.stringify(process)};
import { mkdirSync, renameSync, rmdirSync } from ${JSON.stringify(fs)};
export async function run() {${body}
}
`;
const native = Object.fromEntries(Object.entries(scenarios).map(([name, body]) => [name, program(body, "lith:storage", "lith:process", "lith:fs")]));

const root = mkdtempSync(join(tmpdir(), "storage-persist-"));
after(() => rmSync(root, { recursive: true, force: true }));
const nodeStorage = new URL("../../host-node/src/lith/storage.mjs", import.meta.url).href;

function onNode(name, cwd) {
  const dir = mkdtempSync(join(root, "node-"));
  writeFileSync(join(dir, "case.ts"), program(scenarios[name], nodeStorage, "node:process", "node:fs") + "await run();\n");
  return spawnSync(process.execPath, ["--no-warnings", `--localstorage-file=${join(dir, "db")}`, join(dir, "case.ts")], { cwd, encoding: "utf8", timeout: 60000 });
}

const FULL = JSON.stringify({ k: "v".repeat(QUOTA - 1) });
const DAMAGED = '{"a":"keep","b":1}';
const A = '{"from":"a"}\n', B = '{"from":"b"}\n';

it("a hard link at the old Node temporary name cannot overwrite the recovery copy", () => {
  const dir = mkdtempSync(join(root, "links-"));
  const path = join(dir, "damaged.json");
  writeFileSync(path, DAMAGED);
  linkSync(path, path + ".tmp");
  const r = onNode("mixed-damage", dir);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), { x: "mine" });
  assert.equal(readFileSync(path + ".bad", "utf8"), DAMAGED);
  assert.equal(readFileSync(path + ".tmp", "utf8"), DAMAGED);
});

for (const [host, start] of [
  ["dev", () => { const c = caseBinary(native); return (name, cwd) => c.spawn(name, { cwd }); }],
  ["release", () => { const c = caseBinary(native, { args: ["--release"] }); return (name, cwd) => c.spawn(name, { cwd }); }],
  ["node", () => onNode],
]) describe(host, () => {
  const spawn = start();
  function run(name, bad) {
    const dir = mkdtempSync(join(root, "run-"));
    for (const [d, text] of [["a", A], ["b", B]]) {
      mkdirSync(join(dir, d));
      writeFileSync(join(dir, d, "settings.json"), text);
    }
    writeFileSync(join(dir, "a/full.json"), FULL);
    writeFileSync(join(dir, "a/damaged.json"), DAMAGED);
    if (bad === null) symlinkSync("missing", join(dir, "a/damaged.json.bad"));
    else if (bad !== undefined) writeFileSync(join(dir, "a/damaged.json.bad"), bad);
    const r = spawn(name, join(dir, "a"));
    assert.deepEqual([r.status, r.signal], [0, null], r.stderr);
    if (bad === null) assert.equal(readlinkSync(join(dir, "a/damaged.json.bad")), "missing");
    return { ...r, file: name => readFileSync(join(dir, name), "utf8") };
  }

  for (const name of ["chdir", "chdir-while-loading"]) it(`${name}: the file named first is the one written`, () => {
    const r = run(name);
    assert.equal(r.file("b/settings.json"), B);
    assert.deepEqual(JSON.parse(r.file("a/settings.json")), { from: "a", new: "1" });
    assert.equal(r.stdout, name === "chdir" ? "" : "a\n");
  });
  it("a merge over the quota changes neither memory nor the file, and another file can be tried", () => {
    const r = run("over-quota");
    assert.equal(r.stdout, "QuotaExceededError\n1 mine\na mine 2\n");
    assert.equal(r.file("a/full.json"), FULL);
    assert.deepEqual(JSON.parse(r.file("a/settings.json")), { from: "a", x: "mine", y: "2" });
  });
  it("only the merged total counts against the quota", () => {
    const r = run("override-shrinks");
    assert.equal(r.stdout, "2 small 1\n");
    assert.deepEqual(JSON.parse(r.file("a/full.json")), { k: "small", other: "1" });
  });
  it("recovery leaves the original name in place until an atomic save", () => {
    const r = run("recover-only");
    assert.equal(r.stdout, "0\n");
    assert.equal(r.file("a/damaged.json"), DAMAGED);
    assert.equal(r.file("a/damaged.json.bad"), DAMAGED);
  });
  it("a damaged file is dropped whole, and kept beside the new one", () => {
    const r = run("mixed-damage");
    assert.equal(r.stdout, "1 null mine\n");
    assert.match(r.stderr, /damaged\.json is not a storage file; starting empty; it is kept as .*damaged\.json\.bad\n/);
    assert.deepEqual(JSON.parse(r.file("a/damaged.json")), { x: "mine" });
    assert.equal(r.file("a/damaged.json.bad"), DAMAGED);
  });
  it("flush rejects while the file cannot be written, and writes once it can", () => {
    const r = run("flush-fails");
    assert.equal(r.stdout, "EISDIR\nEISDIR\nflushed\n");
    assert.match(r.stderr, /lith: localStorage: cannot write .*settings\.json: /);
    assert.equal(r.file("a/kept.json"), A);
    assert.deepEqual(JSON.parse(r.file("a/settings.json")), { from: "a", new: "1" });
  });
  it("the first damaged file that was kept stays", () => {
    const r = run("mixed-damage", "older");
    assert.match(r.stderr, /starting empty; the next save replaces it, because .*damaged\.json\.bad already exists\n/);
    assert.deepEqual(JSON.parse(r.file("a/damaged.json")), { x: "mine" });
    assert.equal(r.file("a/damaged.json.bad"), "older");
    assert.match(run("mixed-damage", null).stderr, /already exists/);
  });
});
