// Android: @lapisui/keychain over the real JNI bridge (@typelith/bindgen-android): an AES-256-GCM key per service in the AndroidKeyStore
// (never exported), the ciphertext of each item in its own file under Context.getNoBackupFilesDir() (not in the cloud / device-transfer
// backup: a restored copy of the ciphertext without its key would never decrypt), written to a temp file and renamed (atomic). The GCM tag
// authenticates the item's slot (service + account). A missing / invalidated key with a ciphertext present is KEY_INVALIDATED, a tampered
// blob CORRUPT. 0 permissions; `interaction: "allow"` has no prompt to show here (biometric gating is @lapisui/keychain/biometric).
// `whenUnlocked*` uses setUnlockedDeviceRequired (a separate key); `*ThisDeviceOnly` is what the no-backup directory already gives.
import type * as Contract from "../contract.ts";
import { PlatformError, ownBytes, type Bytes } from "@lapisui/capability-types";
import { Cipher, File, FileOutputStream, Files, GCMParameterSpec, KeyGenParameterSpec_Builder, KeyGenerator, KeyStore, type Context, type Key } from "../gen/android.gen.js";
import { applicationContext } from "./android-bridge.js";
import { DECRYPT_MODE, ENCRYPT_MODE, GCM_TAG_BITS, KEY_PURPOSE_ENCRYPT_DECRYPT, aad, accountFile, checkSize, deleteFile, java, keyAlias, open, seal, serviceDir, serviceOf, unlockedOnly, withEitherKey } from "./android-map.js";

/** Replaces `file` with `bytes`, on the disk before it takes the old one's place. */
function replaceFile(file: File, bytes: Uint8Array): void {
  const staged = File.init(`${file.getAbsolutePath() ?? ""}.tmp`);
  try {
    const out = FileOutputStream.init(staged);
    try {
      out.writeByteArray(bytes);
      const fd = out.getFD();
      try { fd?.sync(); } finally { void fd?.close(); }
    } finally { out.close_(); void out.close(); }
    if (!staged.renameTo(file)) throw new PlatformError("INTERNAL", "rename failed");
  } finally {
    void staged.close();
  }
}

const KEYSTORE = "AndroidKeyStore";
const GCM = "AES/GCM/NoPadding";
const ROOT = "lith-keychain";

/** Runs `f`, mapping a Java exception (the bridge's INTERNAL with the Throwable's text) to the contract's code. */

function keyStore(): KeyStore {
  const ks = KeyStore.getInstance(KEYSTORE);
  if (ks === undefined) throw new PlatformError("HARDWARE_UNAVAILABLE");
  ks.load(undefined, undefined);
  return ks;
}

/** The service's key; created on first write, never on read (a missing key is then KEY_INVALIDATED, not a fresh unrelated key). */
function secretKey(alias: string, create: boolean, unlocked: boolean): Key | undefined {
  const ks = keyStore();
  try {
    if (!ks.containsAlias(alias)) {
      if (!create) return undefined;
      generate(alias, unlocked);
    }
    return ks.getKey(alias, undefined);
  } finally {
    void ks.close();
  }
}

function generate(alias: string, unlocked: boolean): void {
  const b0 = KeyGenParameterSpec_Builder.init(alias, KEY_PURPOSE_ENCRYPT_DECRYPT);
  const handles = [b0];
  try {
    const step = (b: KeyGenParameterSpec_Builder | undefined): KeyGenParameterSpec_Builder => {
      if (b === undefined) throw new PlatformError("INTERNAL");
      handles.push(b);
      return b;
    };
    let b = step(b0.setBlockModes(["GCM"]));
    b = step(b.setEncryptionPaddings(["NoPadding"]));
    b = step(b.setKeySize(256));
    b = step(b.setRandomizedEncryptionRequired(true));
    if (unlocked) b = step(b.setUnlockedDeviceRequired(true));
    const spec = b.build();
    if (spec === undefined) throw new PlatformError("INTERNAL");
    const gen = KeyGenerator.getInstanceStringString("AES", KEYSTORE);
    try {
      gen?.initAlgorithmParameterSpec(spec);
      void gen?.generateKey();
    } finally {
      void gen?.close();
      void spec.close();
    }
  } finally {
    for (const h of handles) void h.close();
  }
}

function itemFile(app: Context, service: string, account: string | undefined, create: boolean): File | undefined {
  const base = app.getNoBackupFilesDir();
  if (base === undefined) throw new PlatformError("HARDWARE_UNAVAILABLE");
  const root = File.initFileString(base, ROOT);
  const name = account === undefined ? "" : accountFile(account), end = name.lastIndexOf("/");
  const dir = File.initFileString(root, serviceDir(service) + (end < 0 ? "" : "/" + name.slice(0, end)));
  void base.close();
  void root.close();
  try {
    if (create) dir.mkdirs();
    return account === undefined ? dir : File.initFileString(dir, name.slice(end + 1));
  } finally {
    if (account !== undefined) void dir.close();
  }
}

async function putBytes(account: string, bytes: Uint8Array, opts: Contract.KeychainOptions | undefined): Promise<void> {
  checkSize(bytes);
  const app = applicationContext();
  const service = serviceOf(opts, app.getPackageName() ?? "");
  java(() => {
    const unlocked = unlockedOnly(opts);
    const key = secretKey(keyAlias(service, unlocked), true, unlocked);
    if (key === undefined) throw new PlatformError("KEY_INVALIDATED");
    const cipher = Cipher.getInstance(GCM);
    const file = itemFile(app, service, account, true);
    try {
      if (cipher === undefined || file === undefined) throw new PlatformError("INTERNAL");
      cipher.init(ENCRYPT_MODE, key);
      cipher.updateAAD(aad(service, account));
      const ciphertext = cipher.doFinalByteArray(bytes);
      const iv = cipher.getIV();
      if (ciphertext === undefined || iv === undefined) throw new PlatformError("INTERNAL");
      replaceFile(file, seal(iv, ciphertext, unlocked));
    } finally {
      void cipher?.close();
      void file?.close();
      void key.close();
    }
  });
}

async function readBytes(account: string, opts: Contract.KeychainOptions | undefined): Promise<Bytes | null> {
  const app = applicationContext();
  const service = serviceOf(opts, app.getPackageName() ?? "");
  return java(() => {
    const file = itemFile(app, service, account, false);
    if (file === undefined) return null;
    try {
      if (!file.exists()) return null;
      const path = file.toPath();
      let blob: Uint8Array | undefined;
      try { blob = Files.readAllBytes(path); } finally { void path?.close(); }
      if (blob === undefined) throw new PlatformError("CORRUPT");
      const { iv, ciphertext, unlocked: stored } = open(blob);
      return withEitherKey(unlockedOnly(opts), unlocked => java(() => {
        const key = secretKey(keyAlias(service, unlocked), false, unlocked);
        if (key === undefined) return undefined;
        const cipher = Cipher.getInstance(GCM);
        const spec = GCMParameterSpec.init(GCM_TAG_BITS, iv);
        try {
          if (cipher === undefined) throw new PlatformError("INTERNAL");
          cipher.initIntKeyAlgorithmParameterSpec(DECRYPT_MODE, key, spec);
          cipher.updateAAD(aad(service, account));
          const plain = cipher.doFinalByteArray(ciphertext);
          if (plain === undefined) throw new PlatformError("CORRUPT");
          return ownBytes(plain);
        } finally {
          void cipher?.close();
          void spec.close();
          void key.close();
        }
      }), stored);
    } finally {
      void file.close();
    }
  });
}

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

export const getBytes: typeof Contract.getBytes = (account, opts) => readBytes(account, opts);

export const getPassword: typeof Contract.getPassword = async (account, opts) => {
  const bytes = await readBytes(account, opts);
  if (bytes === null) return null;
  try { return decoder.decode(bytes); } catch (error) { throw new PlatformError("CORRUPT", error); }
};

export const setBytes: typeof Contract.setBytes = (account, bytes, opts) => putBytes(account, bytes, opts);

export const setPassword: typeof Contract.setPassword = (account, password, opts) => putBytes(account, encoder.encode(password), opts);

export const deleteItem: typeof Contract.deleteItem = async (account, opts) => {
  const app = applicationContext();
  const service = serviceOf(opts, app.getPackageName() ?? "");
  java(() => {
    const file = itemFile(app, service, account, false);
    try { if (file !== undefined) deleteFile(file); } finally { void file?.close(); }
  });
};
