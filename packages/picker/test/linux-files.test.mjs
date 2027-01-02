// Picked files on Linux without a portal: the limit of readBytes holds for what is read, and media that the chooser let through is
// not refused for an extension this package does not know.
import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { importWithStubs } from "../../lapis-capability-types/test/support/stub-host.mjs";

// after the loader above, which a static import would not wait for
const { pickedDirectory, pickedFile } = await import("../src/host/posix-files.ts");

test("readBytes counts what it reads, not what the file held when it was picked", async t => {
  const dir = mkdtempSync(join(tmpdir(), "lith-picked-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const log = join(dir, "a.log");
  writeFileSync(log, "x");
  const file = await pickedFile(log);
  assert.equal((await file.readBytes(1)).length, 1, "exactly the limit");
  appendFileSync(log, "y".repeat(1 << 20));
  await assert.rejects(file.readBytes(8), { code: "TOO_LARGE" });
  assert.equal((await file.readBytes((1 << 20) + 1)).length, (1 << 20) + 1);
  await file.close();
});

test("a choice of photos may hold one of an unknown type, not one of a wrong type", async t => {
  const dir = mkdtempSync(join(tmpdir(), "lith-media-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const name of ["a.jpg", "b.HEIC", "c.tiff", "d.avi", "e.raw9", "f.txt"]) writeFileSync(join(dir, name), name);
  const pick = async names => {
    const state = { uris: names.map(n => "file://" + join(dir, n)) };
    return (await linuxPicker(state)).pickMedia({ maxItems: 9 });
  };
  const chosen = await pick(["a.jpg", "b.HEIC", "c.tiff", "d.avi", "e.raw9"]);
  assert.deepEqual(chosen.files.map(f => f.mimeType), ["image/jpeg", "image/heic", "image/tiff", "video/x-msvideo", "application/octet-stream"]);
  await assert.rejects(pick(["a.jpg", "f.txt"]), { code: "UNSUPPORTED_OPTION" });
});

/** The host with the portal's answer given. */
const linuxPicker = state => importWithStubs(new URL("../src/host/linux.ts", import.meta.url), {
  "lith:ffi": `export const dbus = { variant: (signature, value) => ({ signature, value, get(s) { if (s !== signature) throw new TypeError(); return value; } }) };`,
  "./linux-portal.js": `export const ask = async () => ({ response: 0 }), chosenPaths = () => state.uris.map(u => u.slice(7)), flag = v => v, text = v => v;`,
}, state);

test("what the portal answers is a file of this machine or an error, never another path or no choice (IP-03)", async t => {
  const dir = mkdtempSync(join(tmpdir(), "lith-uris-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const name of ["a.txt", "100%.txt", "b%2Fc.txt", "ä b.txt"]) writeFileSync(join(dir, name), name);
  const state = { response: 0 };
  const variant = `const variant = (signature, value) => ({ signature, value, get(s) { if (s !== signature) throw new TypeError(); return value; } });`;
  const portal = await importWithStubs(new URL("../src/host/linux-portal.ts", import.meta.url), {
    "lith:ffi": `${variant} export const dbus = { variant };`,
    "@lapisui/core/window-runtime": "export const windowClosing = () => undefined;",
    "@typelith/bindgen-dbus/errors": `export const busError = e => e;`,
    "@typelith/bindgen-dbus/portal": `${variant} export const PORTAL = "", PORTAL_PATH = "", portalRequest = async () => ({ code: state.response, results: new Map([["uris", variant("as", state.uris)]]) });`,
    "../gen/linux.gen.js": `export class FileChooser {}`,
  }, state);
  const { openFile, openFiles, saveFile } = await importWithStubs(new URL("../src/host/linux.ts", import.meta.url), {
    "lith:ffi": `${variant} export const dbus = { variant };`,
    "./linux-portal.js": `export const { ask, chosenPaths, flag, text } = state;`,
  }, portal);
  const names = async uris => { state.uris = uris; return (await openFiles())?.files.map(f => f.name) ?? null; };
  assert.deepEqual(await names(["", "100%25.txt", "b%252Fc.txt", "%C3%A4%20b.txt"].map(n => `file://${dir}/${n || "a.txt"}`)), ["a.txt", "100%.txt", "b%2Fc.txt", "ä b.txt"]);
  assert.deepEqual(await names([`file://localhost${dir}/a.txt`]), ["a.txt"]);
  state.uris = [`file://${dir}/a.txt`];
  assert.equal((await openFile())?.name, "a.txt");
  for (const uri of ["smb://server/share/a.txt", `file://elsewhere${dir}/a.txt`, `file://${dir}/b%2Fc.txt`, "a.txt"]) {
    await assert.rejects(names([`file://${dir}/a.txt`, uri]), { code: "UNSUPPORTED_OPTION" }, uri);
    state.uris = [uri];
    await assert.rejects(saveFile(), { code: "UNSUPPORTED_OPTION" }, uri);
  }
  state.response = 1;
  assert.equal(await names([]), null);
  assert.equal(await openFile(), null);
  assert.equal(await saveFile(), null);
});

test("a save that has happened is no failure when the file cannot be measured afterwards (IP-04)", async t => {
  const dir = mkdtempSync(join(tmpdir(), "lith-saved-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "a.txt");
  writeFileSync(path, "old");
  const { desktopFile } = await importWithStubs(new URL("../src/host/desktop-file.ts", import.meta.url), {
    "lith:fs": `export const file = null, readStream = null, statSync = () => { throw new Error("EACCES"); };`,
  }, {});
  const picked = desktopFile(path, "a.txt", "text/plain", true, 3);
  await new Blob(["new"]).stream().pipeTo(await picked.createWritable());
  assert.deepEqual([readFileSync(path, "utf8"), picked.size], ["new", null]);
});

test("a link in a chosen directory is there only when it leads inside it", async t => {
  const dir = mkdtempSync(join(tmpdir(), "lith-links-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const chosen = join(dir, "chosen");
  mkdirSync(join(chosen, "sub"), { recursive: true });
  writeFileSync(join(chosen, "a.txt"), "inside");
  writeFileSync(join(dir, "secret"), "outside");
  for (const [name, target] of [["in", "a.txt"], ["dir-in", "sub"], ["out", "../secret"], ["dir-out", ".."], ["broken", "nothing"], ["sub/up", ".."], ["sub/aside", "../a.txt"]]) symlinkSync(target, join(chosen, name));
  const root = await pickedDirectory(chosen, false);
  const list = async directory => new Map((await Array.fromAsync(directory.entries())).map(e => [e.name, e]));
  const top = await list(root);
  assert.deepEqual([...top.keys()].sort(), ["a.txt", "dir-in", "in", "sub"]);
  assert.equal(top.get("dir-in").kind, "directory");
  const linked = await root.openFile(top.get("in").id);
  assert.deepEqual([linked.name, await linked.readBytes(100)], ["in", new Uint8Array(Buffer.from("inside"))]);
  // inside the chosen directory is enough, also from a subdirectory; a link to a directory that holds the listed one would never end
  assert.deepEqual([...(await list(await root.openDirectory(top.get("sub").id))).keys()], ["aside"]);
  // retargeted after it was listed
  rmSync(join(chosen, "in"));
  symlinkSync("../secret", join(chosen, "in"));
  await assert.rejects(root.openFile(top.get("in").id), { code: "UNSUPPORTED_OPTION" });
  await root.close();
  rmSync(join(chosen, "a.txt"));
  symlinkSync("../secret", join(chosen, "a.txt"));
  await assert.rejects(linked.openStream(), { code: "UNSUPPORTED_OPTION" });
  await assert.rejects(linked.asFile(), { code: "UNSUPPORTED_OPTION" });
  await linked.close();
});

test("directory links are confined by identity on both case-sensitive and case-insensitive volumes", async t => {
  const dir = mkdtempSync(join(tmpdir(), "lith-case-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const root = join(dir, "Folder"), other = join(dir, "folder");
  mkdirSync(root);
  const sensitive = mkdirSync(other, { recursive: true }) !== undefined;
  writeFileSync(join(root, "one"), "inside");
  if (sensitive) writeFileSync(join(other, "one"), "outside");
  symlinkSync("../folder/one", join(root, "alias"));
  symlinkSync("../folder", join(root, "cycle"));
  const picked = await pickedDirectory(root, false);
  const entries = await Array.fromAsync(picked.entries());
  assert.deepEqual(entries.map(e => e.name).sort(), sensitive ? ["one"] : ["alias", "one"]);
  const file = await picked.openFile(entries.find(e => e.name === (sensitive ? "one" : "alias")).id);
  await picked.close();
  assert.equal(new TextDecoder().decode(await file.readBytes(10)), "inside");
  await file.close();
});

test("a file system whose inode numbers are rounded or change still gives its folders, and keeps links inside them", async t => {
  const dir = mkdtempSync(join(tmpdir(), "lith-inode-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const root = join(dir, "root");
  mkdirSync(join(root, "sub"), { recursive: true });
  mkdirSync(join(dir, "other"));
  for (const path of ["root/one", "root/sub/two", "other/three"]) writeFileSync(join(dir, path), path);
  symlinkSync("../other/three", join(root, "out"));
  symlinkSync("sub/two", join(root, "in"));
  symlinkSync("..", join(root, "sub/up"));
  let next = 0;
  for (const ino of [() => 2 ** 60, () => ++next]) {
    const { pickedDirectory } = await importWithStubs(new URL("../src/host/posix-files.ts", import.meta.url), {
      // rounding can make all numbers one, and a network file system can give a file another number each time
      "lith:fs": `import * as fs from "node:fs/promises";
        export const { readdir, realpath } = fs;
        export const stat = async path => Object.assign(await fs.stat(path), { ino: state.ino() });`,
    }, { ino });
    const picked = await pickedDirectory(root, false);
    const entries = await Array.fromAsync(picked.entries());
    assert.deepEqual(entries.map(e => e.name).sort(), ["in", "one", "sub"]);
    const sub = await picked.openDirectory(entries.find(e => e.name === "sub").id);
    assert.deepEqual((await Array.fromAsync(sub.entries())).map(e => e.name), ["two"]);
    await sub.close();
    await picked.close();
  }
});
