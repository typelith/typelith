// Pure WebAuthn Level 3 JSON encoding/decoding for Android CredentialManager (unit-tested without a device).
import type * as Contract from "../contract.ts";
import { PlatformError, type Bytes, type PlatformErrorCode } from "@lapisui/capability-types";

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

export function toBase64Url(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i]!;
    const b = i + 1 < bytes.length ? bytes[i + 1]! : 0;
    const c = i + 2 < bytes.length ? bytes[i + 2]! : 0;
    out += B64[a >> 2]! + B64[((a & 3) << 4) | (b >> 4)]!;
    if (i + 1 < bytes.length) out += B64[((b & 15) << 2) | (c >> 6)]!;
    if (i + 2 < bytes.length) out += B64[c & 63]!;
  }
  return out;
}

export function fromBase64Url(text: string): Bytes {
  const clean = text.replace(/=+$/, "");
  const pad = text.length - clean.length;
  if (pad > 2 || (pad > 0 && text.length % 4 !== 0) || clean.length % 4 === 1) {
    throw new PlatformError("CORRUPT", "invalid base64url in passkey response");
  }
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let p = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const a = B64.indexOf(clean[i]!);
    const b = i + 1 < clean.length ? B64.indexOf(clean[i + 1]!) : 0;
    const c = i + 2 < clean.length ? B64.indexOf(clean[i + 2]!) : 0;
    const d = i + 3 < clean.length ? B64.indexOf(clean[i + 3]!) : 0;
    if (a < 0 || b < 0 || c < 0 || d < 0) throw new PlatformError("CORRUPT", "invalid base64url in passkey response");
    out[p++] = (a << 2) | (b >> 4);
    if (i + 2 < clean.length) out[p++] = ((b & 15) << 4) | (c >> 2);
    if (i + 3 < clean.length) out[p++] = ((c & 3) << 6) | d;
  }
  return out;
}

export function encodeCreationOptions(req: Contract.PublicKeyCreationOptions): string {
  return JSON.stringify({
    challenge: toBase64Url(req.challenge),
    rp: req.rp,
    user: { id: toBase64Url(req.user.id), name: req.user.name, displayName: req.user.displayName },
    pubKeyCredParams: req.pubKeyCredParams,
    ...(req.timeout !== undefined ? { timeout: req.timeout } : {}),
    ...(req.excludeCredentials ? { excludeCredentials: req.excludeCredentials.map(c => ({ type: c.type, id: toBase64Url(c.id), ...(c.transports ? { transports: c.transports } : {}) })) } : {}),
    ...(req.authenticatorSelection ? { authenticatorSelection: req.authenticatorSelection } : {}),
    ...(req.attestation ? { attestation: req.attestation } : {}),
  });
}

export function encodeRequestOptions(req: Contract.PublicKeyRequestOptions): string {
  return JSON.stringify({
    challenge: toBase64Url(req.challenge),
    ...(req.rpId !== undefined ? { rpId: req.rpId } : {}),
    ...(req.timeout !== undefined ? { timeout: req.timeout } : {}),
    ...(req.allowCredentials ? { allowCredentials: req.allowCredentials.map(c => ({ type: c.type, id: toBase64Url(c.id), ...(c.transports ? { transports: c.transports } : {}) })) } : {}),
    ...(req.userVerification !== undefined ? { userVerification: req.userVerification } : {}),
  });
}

export function decodeRegistrationResponse(json: string): Contract.RegistrationCredential {
  const parsed = JSON.parse(json) as {
    id?: string; rawId?: string; authenticatorAttachment?: string | null;
    response?: { clientDataJSON?: string; attestationObject?: string; transports?: string[] };
  };
  if (!parsed.id || !parsed.response?.clientDataJSON || !parsed.response?.attestationObject) {
    throw new PlatformError("CORRUPT", "malformed passkey registration JSON");
  }
  return {
    id: parsed.id,
    rawId: fromBase64Url(parsed.rawId ?? parsed.id),
    type: "public-key",
    authenticatorAttachment: parsed.authenticatorAttachment ?? null,
    response: {
      clientDataJSON: fromBase64Url(parsed.response.clientDataJSON),
      attestationObject: fromBase64Url(parsed.response.attestationObject),
      ...(parsed.response.transports ? { transports: parsed.response.transports } : {}),
    },
  };
}

export function decodeAuthenticationResponse(json: string): Contract.AuthenticationCredential {
  const parsed = JSON.parse(json) as {
    id?: string; rawId?: string; authenticatorAttachment?: string | null;
    response?: { clientDataJSON?: string; authenticatorData?: string; signature?: string; userHandle?: string | null };
  };
  if (!parsed.id || !parsed.response?.clientDataJSON || !parsed.response?.authenticatorData || !parsed.response?.signature) {
    throw new PlatformError("CORRUPT", "malformed passkey authentication JSON");
  }
  return {
    id: parsed.id,
    rawId: fromBase64Url(parsed.rawId ?? parsed.id),
    type: "public-key",
    authenticatorAttachment: parsed.authenticatorAttachment ?? null,
    response: {
      clientDataJSON: fromBase64Url(parsed.response.clientDataJSON),
      authenticatorData: fromBase64Url(parsed.response.authenticatorData),
      signature: fromBase64Url(parsed.response.signature),
      userHandle: parsed.response.userHandle ? fromBase64Url(parsed.response.userHandle) : null,
    },
  };
}

/** Maps an Android CredentialManager exception type string (CreateCredentialException / GetCredentialException) to PlatformErrorCode. */
export function mapCredentialException(type: string | null): PlatformErrorCode {
  if (type === null) return "INTERNAL";
  if (type.includes("USER_CANCELED") || type.includes("USER_CANCELLED")) return "USER_CANCELLED";
  if (type.includes("UNSUPPORTED")) return "UNSUPPORTED_OS";
  if (type.includes("NO_CREATE_OPTIONS") || type.includes("NO_CREDENTIAL") || type.includes("PROVIDER_CONFIGURATION")) {
    return "HARDWARE_UNAVAILABLE";
  }
  return "INTERNAL";
}
