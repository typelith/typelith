import { createSigningKey, deleteSigningKey, getSigningKey, sign, PlatformError } from "@lapisui/keychain/signing";

export async function roundTrip(id: string, create: boolean): Promise<string> {
  const key = create ? await createSigningKey(id) : await getSigningKey(id);
  if (!key || key.publicKey.length !== 65 || key.publicKey[0] !== 4) throw new Error("invalid public point");
  const verifyKey = await crypto.subtle.importKey("raw", key.publicKey, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
  const message = Uint8Array.of(99, 0, 1, 128, 255).subarray(1);
  const signature = await sign(id, message);
  if (signature.length !== 64 || !await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, verifyKey, signature, message))
    throw new Error("invalid signature");
  return key.protection + " " + key.publicKey.toHex();
}

export async function concurrent(id: string): Promise<string> {
  const results = await Promise.all([roundTrip(id, true), roundTrip(id, true)]);
  if (results[0] !== results[1] || results[0] !== await roundTrip(id, false)) throw new Error("key replaced");
  return results[0]!;
}

export async function remove(id: string): Promise<string> {
  await deleteSigningKey(id);
  await deleteSigningKey(id);
  if (await getSigningKey(id) !== null) throw new Error("key not deleted");
  try { await sign(id, Uint8Array.of(1)); }
  catch (error) { if (error instanceof PlatformError) return error.code; throw error; }
  throw new Error("signed without a key");
}
