import assert from "node:assert/strict";
import test from "node:test";
import * as fallback from "@lapisui/picker";
import { openFile, openFiles, openDirectory, saveFile, exportFile, pickMedia } from "../src/host/web.ts";

const file = new File(["abc"], "sample.png", { type: "image/png" });
const handle = { kind: "file", name: file.name, getFile: async () => file };
test("default host refuses all operations", async () => {
  for (const fn of [fallback.openFile, fallback.openFiles, fallback.openDirectory, fallback.saveFile, fallback.exportFile, fallback.pickMedia]) {
    await assert.rejects(fn(), { code: "UNSUPPORTED_OS" });
  }
});

test("bounded bytes, cancellation, reopen and selection lifetime", async t => {
  let lastOpts;
  globalThis.showOpenFilePicker = async opts => { lastOpts = opts; return [handle]; };
  t.after(() => { delete globalThis.showOpenFilePicker; });
  const single = await openFile();
  assert.equal(lastOpts.multiple, false);
  assert.equal(await single.asFile(), file);
  await single.close();
  const selected = await openFiles();
  assert.equal(lastOpts.multiple, true);
  const [item] = selected.files;
  assert.equal(item.replay, "reopen");
  assert.equal(await item.asFile(), file);
  await assert.rejects(item.readBytes(2), { code: "TOO_LARGE" });
  await assert.rejects(item.readBytes(), RangeError);
  await assert.rejects(item.openStream({ signal: AbortSignal.abort() }), { name: "AbortError" });
  assert.deepEqual(await item.readBytes(3), Uint8Array.of(97, 98, 99));
  const stream = await item.openStream();
  await selected[Symbol.asyncDispose]();
  await assert.rejects(stream.getReader().read(), { name: "AbortError" });
  await assert.rejects(item.asFile(), { name: "AbortError" });
  globalThis.showOpenFilePicker = async () => { throw new DOMException("", "AbortError"); };
  assert.equal(await openFile(), null);
  assert.equal(await openFiles(), null);
});

test("directory IDs are scoped to the lease and kind", async t => {
  const child = { kind: "directory", name: "sub", async *values() {} };
  globalThis.showDirectoryPicker = async () => ({ async *values() { yield handle; yield child; } });
  t.after(() => { delete globalThis.showDirectoryPicker; });
  const dir = await openDirectory();
  const [a, b] = await Array.fromAsync(dir.entries());
  assert.notEqual(a.id, a.name);
  await assert.rejects(dir.openFile(a.name), { code: "UNSUPPORTED_OPTION" });
  await assert.rejects(dir.openFile(b.id), { code: "UNSUPPORTED_OPTION" });
  assert.equal(await (await dir.openFile(a.id)).asFile(), file);
  assert.deepEqual(await Array.fromAsync((await dir.openDirectory(b.id)).entries()), []);
  await dir.close();
  await assert.rejects(dir.openFile(a.id), { name: "AbortError" });
});

test("streamed export commits, disposal rolls back, cancelled picker leaves source unopened", async t => {
  const log = [];
  globalThis.showSaveFilePicker = async ({ suggestedName }) => ({
    name: suggestedName, createWritable: async () => ({
      async write(bytes) { log.push(...bytes); }, async close() { log.push("commit"); }, async abort() { log.push("abort"); },
    }),
  });
  t.after(() => { delete globalThis.showSaveFilePicker; });
  const source = { name: file.name, openStream: async () => file.stream() };
  assert.equal(await exportFile(source), "written");
  await (await saveFile()).close();
  assert.deepEqual(log, [97, 98, 99, "commit", "abort"]);
  globalThis.showSaveFilePicker = async () => { throw new DOMException("", "AbortError"); };
  assert.equal(await exportFile({ ...source, openStream: assert.fail }), null);
});

test("input fallback enforces media limit, cancel returns null, and download reports submission only", async t => {
  const input = { files: [file], click() { this.onchange(); } };
  const link = { click() { assert.match(this.href, /^blob:/); } };
  globalThis.document = { createElement: tag => tag === "input" ? input : link };
  t.after(() => { delete globalThis.document; });
  assert.equal((await pickMedia()).files.length, 1);
  assert.equal(input.accept, "image/*,video/*");
  input.files.push(file);
  await assert.rejects(pickMedia(), { code: "UNSUPPORTED_OPTION" });
  input.click = function () { this.oncancel(); };
  assert.equal(await openFile(), null);
  assert.equal(await openFiles(), null);
  assert.equal(await pickMedia(), null);
  assert.equal(await exportFile(file), "submitted");
  assert.equal(link.download, file.name);
});

/** A FileSystemFileHandle over `content`: a writable changes it when it closes. */
function savedHandle(content) {
  let current = new File([content], "note.txt", { type: "text/plain" });
  return { kind: "file", name: "note.txt", getFile: async () => current, createWritable: async () => {
    const parts = [];
    return { async write(bytes) { parts.push(bytes); }, async close() { current = new File(parts, "note.txt", { type: "text/plain" }); }, async abort() {} };
  } };
}

test("a picked file is saved back through its handle; abort and closing the lease leave it as it was", async t => {
  const target = savedHandle("old");
  const text = async () => (await target.getFile()).text();
  globalThis.showOpenFilePicker = async () => [target];
  t.after(() => { delete globalThis.showOpenFilePicker; });
  const { files: [picked] } = await openFiles();
  for (const content of ["first edit", "second"]) {
    await new Blob([content]).stream().pipeTo(await picked.createWritable());
    assert.equal(await text(), content);
    assert.equal(picked.size, content.length);
    assert.equal(new TextDecoder().decode(await picked.readBytes(content.length)), content);
  }
  const given = (await picked.createWritable()).getWriter();
  await given.write(new Uint8Array(1));
  await given.abort();
  const unfinished = (await picked.createWritable()).getWriter();
  await unfinished.write(new Uint8Array(1));
  await picked.close();
  await assert.rejects(unfinished.close(), { code: "INTERNAL" });
  assert.equal(await text(), "second");
  await assert.rejects(picked.createWritable(), { name: "AbortError" });
});

test("a file is not writable without a handle, without permission, or in a directory opened for reading", async t => {
  t.after(() => { delete globalThis.document; delete globalThis.showOpenFilePicker; delete globalThis.showDirectoryPicker; });
  globalThis.document = { createElement: () => ({ files: [file], click() { this.onchange(); } }) };
  await assert.rejects((await openFiles()).files[0].createWritable(), { code: "UNSUPPORTED_OS" });
  const refusing = { ...savedHandle("old"), createWritable: async () => { throw new DOMException("", "NotAllowedError"); } };
  globalThis.showOpenFilePicker = async () => [refusing];
  await assert.rejects((await openFiles()).files[0].createWritable(), { code: "PERMISSION_DENIED" });
  globalThis.showDirectoryPicker = async () => ({ async *values() { yield savedHandle("old"); } });
  for (const [mode, refused] of [[undefined, true], ["read", true], ["readwrite", false]]) {
    const dir = await openDirectory(mode && { mode });
    const [entry] = await Array.fromAsync(dir.entries());
    const saving = (await dir.openFile(entry.id)).createWritable();
    if (refused) await assert.rejects(saving, { code: "PERMISSION_DENIED" });
    else await (await saving).abort();
  }
});

test("a save that has happened is no failure when the file cannot be read again; the next read says so (IP-04)", async t => {
  const target = savedHandle("old"), getFile = target.getFile;
  globalThis.showOpenFilePicker = async () => [target];
  t.after(() => { delete globalThis.showOpenFilePicker; });
  const { files: [picked] } = await openFiles();
  target.getFile = async () => { throw new DOMException("", "NotReadableError"); };
  await new Blob(["new"]).stream().pipeTo(await picked.createWritable());
  assert.equal(await (await getFile()).text(), "new");
  assert.equal(picked.size, null);
  await assert.rejects(picked.asFile(), { name: "PlatformError" });
  await assert.rejects(picked.readBytes(9), { name: "PlatformError" });
  // Both reads reopen after the failed refresh. The second replaces the cached snapshot before the first resumes.
  const snapshots = [new File(["a"], target.name), await getFile()];
  target.getFile = async () => snapshots.shift();
  const [bytes, replacement] = await Promise.all([picked.readBytes(1), picked.asFile()]);
  assert.deepEqual(bytes, Uint8Array.of(97));
  assert.equal(await replacement.text(), "new");
  target.getFile = getFile;
  assert.equal(new TextDecoder().decode(await picked.readBytes(9)), "new");
  assert.equal(picked.size, 3);
  target.createWritable = async () => ({ async write() {}, async close() { throw new DOMException("", "QuotaExceededError"); }, async abort() {} });
  await assert.rejects(new Blob(["lost"]).stream().pipeTo(await picked.createWritable()), { name: "PlatformError" });
});

test("a picked file that cannot be read any more is a typed error, and a file input is not clicked in vain", async t => {
  const gone = { kind: "file", name: "a", getFile: async () => { throw new DOMException("", "NotFoundError"); } };
  globalThis.showOpenFilePicker = async () => [gone];
  globalThis.showDirectoryPicker = async () => ({ async *values() { yield gone; } });
  t.after(() => { delete globalThis.showOpenFilePicker; delete globalThis.showDirectoryPicker; });
  await assert.rejects(openFiles(), { name: "PlatformError" });
  const dir = await openDirectory();
  const [{ id }] = await Array.fromAsync(dir.entries());
  await assert.rejects(dir.openFile(id), { name: "PlatformError" });
  delete globalThis.showOpenFilePicker;
  // without a user activation the input opens nothing and answers nothing
  globalThis.document = { createElement: () => ({ click() {} }) };
  Object.defineProperty(navigator, "userActivation", { configurable: true, value: { isActive: false } });
  t.after(() => { delete globalThis.document; delete navigator.userActivation; });
  await assert.rejects(openFiles(), { code: "PERMISSION_DENIED" });
});
