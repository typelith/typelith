import { createAndroidBinding } from "@typelith/bindgen-android";
import { PlatformError, type Bytes } from "@lapisui/capability-types";
import { installTransport, LapisSigning } from "../../gen/android-signing.gen.js";
import { JNI_TABLE } from "../../gen/android-signing.jni.gen.js";
import type { SigningKey } from "../../signing.ts";
import { accountFile, codeOfJava, java } from "../android-map.js";
import { rawSignature } from "./der.js";

const ensure = createAndroidBinding(JNI_TABLE, installTransport);
function call<T>(run: () => T): T {
  ensure();
  return java(run, message => {
    if (/UserNotAuthenticatedException/.test(message)) return "LOCKED";
    if (/UnrecoverableKeyException|SignatureException|InvalidKeySpecException/.test(message)) return "KEY_INVALIDATED";
    if (/UnsupportedOperationException|NoSuch(Algorithm|Provider)Exception|InvalidAlgorithmParameterException|ProviderException/.test(message))
      return "UNSUPPORTED_OS";
    return codeOfJava(message);
  });
}

function describe(id: string, create: boolean): SigningKey | null {
  return call<SigningKey | null>(() => {
    const key = LapisSigning.open(accountFile(id), create);
    if (!key) return null;
    try {
      const publicKey = key.publicPoint();
      if (!publicKey) throw new PlatformError("KEY_INVALIDATED");
      return { publicKey: publicKey.slice(), protection: key.hardware() ? "hardware" : "system" };
    } finally { void key.close(); }
  });
}

export async function createSigningKey(id: string): Promise<SigningKey> {
  const key = describe(id, true);
  if (!key) throw new PlatformError("KEY_INVALIDATED");
  return key;
}
export async function getSigningKey(id: string): Promise<SigningKey | null> { return describe(id, false); }
export async function deleteSigningKey(id: string): Promise<void> { call(() => LapisSigning.remove(accountFile(id))); }
export async function sign(id: string, data: Uint8Array): Promise<Bytes> {
  return call(() => {
    const key = LapisSigning.open(accountFile(id), false);
    if (!key) throw new PlatformError("KEY_INVALIDATED");
    try {
      const der = key.signature(data);
      if (!der) throw new PlatformError("KEY_INVALIDATED");
      return rawSignature(der);
    } finally { void key.close(); }
  });
}
