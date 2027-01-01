// The Windows host over a Credential Manager in memory: one credential per target name (compared without case), a write replaces it, as CredWriteW does.
import { test } from "node:test";
import assert from "node:assert/strict";
import "../../host-node/src/ts-loader.mjs";
import { registerHooks } from "node:module";

const store = globalThis.__lithCredentials = new Map();
const module = text => "data:text/javascript," + encodeURIComponent(text);
const win32 = module(`
  const memory = globalThis.__lithMemory ??= new Map();
  let error = 0;
  export const setError = code => { error = code; return 0; };
  export const lastError = () => error;
  export const wide = text => { const b = Buffer.alloc(text.length * 2 + 2); b.write(text, "utf16le"); return new Uint8Array(b); };
  export const fromWide = bytes => { const text = Buffer.from(bytes).toString("utf16le"), end = text.indexOf("\\0"); return end < 0 ? text : text.slice(0, end); };
  export const executableName = () => "app.exe";
  export class NativeBlock {
    static of(bytes) { const b = new NativeBlock(); b.address = BigInt(memory.size + 1) << 20n; memory.set(b.address, Uint8Array.from(bytes)); return b; }
    view() { return memory.get(this.address); }
    free() {}
  }
  const view = b => new DataView(b.buffer, b.byteOffset, b.byteLength);
  export const readPointer = (b, at) => view(b).getBigUint64(at, true), writePointer = (b, at, v) => view(b).setBigUint64(at, v, true);
  export const readU32 = (b, at) => view(b).getUint32(at, true), writeU32 = (b, at, v) => view(b).setUint32(at, v, true);
  export const readWide = address => fromWide(memory.get(address));
  export const toBuffer = (address, size) => memory.get(address).slice(0, size);
`);
const gen = module(`
  import { fromWide, NativeBlock, readPointer, readWide, setError, toBuffer, wide, writePointer } from ${JSON.stringify(win32)};
  const store = globalThis.__lithCredentials;
  export const CREDENTIALW = { size: 80, fields: { Type: { offset: 4 }, TargetName: { offset: 8 }, CredentialBlobSize: { offset: 32 }, CredentialBlob: { offset: 40 }, Persist: { offset: 48 }, UserName: { offset: 72 } } };
  export const CRED_TYPE_GENERIC = 1, CRED_PERSIST_LOCAL_MACHINE = 2, CredFree = () => {};
  const casing = new Map(); // a target name is found without case and comes back as it was written
  export const CredWriteW = cred => {
    const name = readWide(readPointer(cred, 8)), copy = Uint8Array.from(cred);
    const data = readPointer(cred, 40);
    if (data) writePointer(copy, 40, NativeBlock.of(toBuffer(data, new DataView(copy.buffer).getUint32(32, true))).address);
    casing.set(name.toLowerCase(), name);
    store.set(name.toLowerCase(), copy);
    return 1;
  };
  export const CredReadW = (name, type, flags, out) => {
    const cred = store.get(fromWide(name).toLowerCase());
    if (cred === undefined) return setError(1168);
    const found = Uint8Array.from(cred), key = fromWide(name).toLowerCase();
    writePointer(found, 8, NativeBlock.of(wide(casing.get(key) ?? key)).address);
    new DataView(out.buffer).setBigUint64(0, NativeBlock.of(found).address, true);
    return 1;
  };
  export const CredDeleteW = name => globalThis.__lithStuck === fromWide(name) ? setError(5) : store.delete(fromWide(name).toLowerCase()) ? 1 : setError(1168);
`);
const replaced = { "@typelith/bindgen-windows/win32": win32, "lith:ffi": win32, "../gen/windows.gen.js": gen };
const hook = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL?.includes("/keychain/src/host/windows.ts") && Object.hasOwn(replaced, specifier)) return { url: replaced[specifier], shortCircuit: true };
    return next(specifier, context);
  },
});
const { deleteItem, getPassword, setPassword } = await import("../src/host/windows.ts");
hook.deregister();

test("items whose service and account hold slashes do not take each other's place", async t => {
  t.beforeEach(() => store.clear());
  const pairs = [["a/b", "c"], ["a", "b/c"], ["a//b", "c"], ["a", "/b/c"], ["a%2Fb", "c"], ["a/b%2F", "c"], ["", "a/b/c"], ["a", "c"], ["a", "C"], ["A", "c"], ["A/b", "c"], ["a", "Alice"], ["a", "alice"]];
  await t.test("each reads back its own", async () => {
    for (const [service, account] of pairs) await setPassword(account, service + "|" + account, { service });
    for (const [service, account] of pairs) assert.equal(await getPassword(account, { service }), service + "|" + account);
    await deleteItem("c", { service: "a/b" });
    assert.equal(await getPassword("c", { service: "a/b" }), null);
    assert.equal(await getPassword("b/c", { service: "a" }), "a|b/c");
  });
  await t.test("an empty account is refused as an option, not as a TypeError", async () => {
    await assert.rejects(setPassword("", "x"), { code: "UNSUPPORTED_OPTION" });
  });
  await t.test("the names that were never ambiguous stay: cmdkey and earlier versions know them", async () => {
    await setPassword("alice", "x", { service: "svc" });
    assert.deepEqual([...store.keys()], ["svc/alice"]);
  });
  await t.test("an item of an earlier version is read, replaced and deleted, and only by its owner", async () => {
    const old = async (service, account, value) => {
      await setPassword(account, value, { service: "tmp" });
      store.set(service + "/" + account, store.get([...store.keys()].at(-1)));
      for (const key of [...store.keys()]) if (key.startsWith("tmp")) store.delete(key);
    };
    await old("a/b", "c", "old");
    assert.equal(await getPassword("c", { service: "a/b" }), "old");
    assert.equal(await getPassword("b/c", { service: "a" }), null);
    await setPassword("b/c", "other", { service: "a" });
    assert.equal(await getPassword("c", { service: "a/b" }), "old");
    await setPassword("c", "new", { service: "a/b" });
    assert.equal(await getPassword("c", { service: "a/b" }), "new");
    await deleteItem("c", { service: "a/b" });
    assert.equal(await getPassword("c", { service: "a/b" }), null);
    assert.equal(await getPassword("b/c", { service: "a" }), "other");
  });
  await t.test("an earlier item that cannot be deleted does not make a stored one a failure, but deleteItem says so", async t => {
    const { mock } = t.mock.method(console, "error", () => {});
    await setPassword("c", "old", { service: "tmp" });
    const [[name, blob]] = store;
    store.clear();
    store.set("a/b/c", blob);
    assert.notEqual(name, "a/b/c");
    globalThis.__lithStuck = "a/b/c";
    try {
      await setPassword("c", "new", { service: "a/b" });
      assert.equal(mock.callCount(), 1);
      const line = mock.calls[0].arguments.join(" ");
      assert.match(line, /could not be deleted/);
      assert.doesNotMatch(line, /a\/b|\bold\b|\bnew\b|"c"/);
      assert.equal(await getPassword("c", { service: "a/b" }), "new");
      await assert.rejects(deleteItem("c", { service: "a/b" }), { code: "INTERNAL" });
      assert.equal(await getPassword("c", { service: "a/b" }), "new");
    } finally {
      globalThis.__lithStuck = undefined;
    }
    await deleteItem("c", { service: "a/b" });
    assert.equal(await getPassword("c", { service: "a/b" }), null);
  });
});

test("the Credential Manager accepts login protection and refuses a screen lock", async () => {
  store.clear();
  for (const accessibility of ["afterFirstUnlock", "afterFirstUnlockThisDeviceOnly"]) {
    await setPassword("a", "test", { accessibility });
    assert.equal(await getPassword("a", { accessibility }), "test");
  }
  for (const accessibility of ["whenUnlocked", "whenUnlockedThisDeviceOnly"]) {
    await assert.rejects(setPassword("a", "changed", { accessibility }), { code: "UNSUPPORTED_OPTION" });
    await assert.rejects(getPassword("a", { accessibility }), { code: "UNSUPPORTED_OPTION" });
    await assert.rejects(deleteItem("a", { accessibility }), { code: "UNSUPPORTED_OPTION" });
  }
  assert.equal(await getPassword("a"), "test");
});
