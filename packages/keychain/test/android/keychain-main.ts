// The e2e program of test/android.test.mjs for @lapisui/keychain: reports through android.util.Log (tag LithE2E). Phases, with pauses where the
// test inspects / tampers the device:
//   1 round trips          2 (after a pause) the tampered item and the invalidated key        3 a second run reads what the first one wrote
import { deleteItem, getBytes, getPassword, setBytes, setPassword } from "@lapisui/keychain";
import { Cipher, File, FileOutputStream, KeyGenParameterSpec_Builder, KeyGenerator, KeyStore } from "../../src/gen/android.gen.js";
import { applicationContext } from "../../src/host/android-bridge.js";
import { keyAlias } from "../../src/host/android-map.js";
import { logLine } from "../../../bindgen-android/test-support/log.js";

const pause = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));
async function code(f: () => Promise<unknown>): Promise<unknown> {
  try { return await f(); } catch (e) { return (e as { code?: string }).code ?? String(e); }
}
const APP = "dev.typelith.e2ekeychain";
const hasKey = (service: string, unlocked: boolean): boolean => {
  const ks = KeyStore.getInstance("AndroidKeyStore")!;
  try { ks.load(undefined, undefined); return ks.containsAlias(keyAlias(service, unlocked)); } finally { void ks.close(); }
};

/** An item as earlier versions stored it, with Android's own classes and nothing of the package: applications that are installed have such.
 *  `6c6567616379` is the service "legacy", `61636374` the account "acct". */
function storeAsBefore(alias: string, version: number, text: string): void {
  let b = KeyGenParameterSpec_Builder.init(alias, 3).setBlockModes(["GCM"])!.setEncryptionPaddings(["NoPadding"])!.setKeySize(256)!.setRandomizedEncryptionRequired(true)!;
  if (version === 2) b = b.setUnlockedDeviceRequired(true)!;
  const generator = KeyGenerator.getInstanceStringString("AES", "AndroidKeyStore")!;
  generator.initAlgorithmParameterSpec(b.build());
  const cipher = Cipher.getInstance("AES/GCM/NoPadding")!;
  cipher.init(1, generator.generateKey());
  cipher.updateAAD(new TextEncoder().encode("lith.keychain\0legacy\0acct"));
  const sealed = cipher.doFinalByteArray(new TextEncoder().encode(text))!, iv = cipher.getIV()!;
  const dir = File.initFileString(applicationContext().getNoBackupFilesDir(), "lith-keychain/6c6567616379");
  dir.mkdirs();
  const out = FileOutputStream.init(File.initFileString(dir, "61636374"));
  out.writeByteArray(Uint8Array.of(version, iv.length, ...iv, ...sealed));
  out.close_();
}
async function readsItemsOfBefore(): Promise<unknown[]> {
  const found: unknown[] = [];
  for (const [version, alias] of [[1, "lith.keychain.default.6c6567616379"], [3, "lith.keychain.default.6c6567616379"], [2, "lith.keychain.unlocked.6c6567616379"]] as const) {
    storeAsBefore(alias, version, "version " + version);
    found.push(await code(() => getPassword("acct", { service: "legacy" })));
    await setPassword("acct", "again " + version, { service: "legacy", ...(version === 2 ? { accessibility: "whenUnlocked" } : {}) });
    found.push(await code(() => getPassword("acct", { service: "legacy" })));
  }
  await deleteItem("acct", { service: "legacy" });
  return [...found, await getPassword("acct", { service: "legacy" })];
}

async function main(): Promise<void> {
  const prior = await getPassword("persist");
  if (prior !== null) {
    logLine("second " + JSON.stringify({ persist: prior, bytes: [...(await getBytes("persist-bytes") ?? [])] }));
    await deleteItem("persist");
    await deleteItem("persist-bytes");
    logLine("done");
    return;
  }
  const bytes = Uint8Array.from({ length: 256 }, (_, i) => i);
  await setPassword("alice", "p4ss ✓ ünï");
  await setBytes("blob", bytes);
  await setPassword("alice", "other-service", { service: "svc2" });
  await setPassword("tamper", "tamper-me-please");
  await setPassword("locked", "unlocked-only", { accessibility: "whenUnlocked" });
  logLine("roundtrip " + JSON.stringify({
    alice: await getPassword("alice"), blob: [...(await getBytes("blob") ?? [])].join() === [...bytes].join(), missing: await getPassword("missing"),
    svc2: await getPassword("alice", { service: "svc2" }), svc2Missing: await getPassword("blob", { service: "svc2" }),
    locked: await getPassword("locked", { accessibility: "whenUnlocked" }),
    large: await code(() => setBytes("big", new Uint8Array((1 << 20) + 1))),
    keys: { appDefault: hasKey(APP, false), svc2: hasKey("svc2", false), appUnlocked: hasKey(APP, true), nobody: hasKey("nobody", false) },
  }));
  logLine("before " + JSON.stringify(await readsItemsOfBefore()));
  await setPassword("alice", "overwritten");
  await setPassword("persist", "survives-the-process");
  await setBytes("persist-bytes", Uint8Array.of(9, 8, 7));
  await deleteItem("blob");
  logLine("after " + JSON.stringify({ alice: await getPassword("alice"), blob: await getBytes("blob") }));
  await pause(7000); // the test (dev build) appends garbage to the "tamper" item
  logLine("tampered " + JSON.stringify(await code(() => getPassword("tamper"))));
  const ks = KeyStore.getInstance("AndroidKeyStore")!;
  ks.load(undefined, undefined);
  ks.deleteEntry(keyAlias("svc2", false));
  void ks.close();
  logLine("invalidated " + JSON.stringify(await code(() => getPassword("alice", { service: "svc2" }))));
  await setPassword("alice", "fresh-key", { service: "svc2" });
  logLine("renewed " + JSON.stringify(await getPassword("alice", { service: "svc2" })));
  logLine("first-done");
}
main().catch((e: unknown) => { logLine("error " + String(e)); });
