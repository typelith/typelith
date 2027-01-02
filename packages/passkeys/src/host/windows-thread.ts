// Windows (@lapisui/passkeys): Win32 WebAuthn API (`webauthn.dll`), bound from real Windows.Win32.winmd
// into ../gen/windows.gen.ts via `lith bindgen winmd` (roots in ../../bindgen/windows/win32.roots).
// Implements available(), create() (WebAuthNAuthenticatorMakeCredential), and
// authenticate() (WebAuthNAuthenticatorGetAssertion) with typed PlatformError mapping.
import { parentPort, workerData } from "lith:worker";
import type { Operation } from "./windows.js";
import type * as Contract from "../contract.ts";
import { PlatformError, type Bytes } from "@lapisui/capability-types";
import { toBuffer } from "lith:ffi";
import { NativeArena, type NativeBlock, readPointer, readU32, readWide, wide, writePointer, writeU32 } from "@typelith/bindgen-windows/win32";
import {
  GetDesktopWindow, GetForegroundWindow,
  WEBAUTHN_ASSERTION, WEBAUTHN_AUTHENTICATOR_GET_ASSERTION_OPTIONS, WEBAUTHN_AUTHENTICATOR_MAKE_CREDENTIAL_OPTIONS,
  WEBAUTHN_CLIENT_DATA, WEBAUTHN_COSE_CREDENTIAL_PARAMETER, WEBAUTHN_COSE_CREDENTIAL_PARAMETERS,
  WEBAUTHN_CREDENTIAL, WEBAUTHN_CREDENTIAL_ATTESTATION, WEBAUTHN_CREDENTIALS,
  WEBAUTHN_RP_ENTITY_INFORMATION, WEBAUTHN_USER_ENTITY_INFORMATION,
  WebAuthNAuthenticatorGetAssertion, WebAuthNAuthenticatorMakeCredential, WebAuthNFreeAssertion,
  WebAuthNFreeCredentialAttestation, WebAuthNGetApiVersionNumber, WebAuthNGetErrorName,
  WebAuthNIsUserVerifyingPlatformAuthenticatorAvailable,
} from "../gen/windows.gen.js";

const WEBAUTHN_RP_VERSION = 1;
const WEBAUTHN_USER_VERSION = 1;
const WEBAUTHN_COSE_VERSION = 1;
const WEBAUTHN_CLIENT_DATA_VERSION = 1;
const WEBAUTHN_CREDENTIAL_VERSION = 1;
const WEBAUTHN_MAKE_CRED_OPTIONS_V3 = 3;
const WEBAUTHN_GET_ASSERTION_OPTIONS_V4 = 4;

const ATT_ANY = 0, ATT_PLATFORM = 1, ATT_CROSS_PLATFORM = 2;
const UV_ANY = 0, UV_REQUIRED = 1, UV_PREFERRED = 2, UV_DISCOURAGED = 3;
const ATTEST_ANY = 0, ATTEST_NONE = 1, ATTEST_INDIRECT = 2, ATTEST_DIRECT = 3;

const TRANSPORT_USB = 1, TRANSPORT_NFC = 2, TRANSPORT_BLE = 4, TRANSPORT_INTERNAL = 16, TRANSPORT_HYBRID = 32;

const NTE_USER_CANCELLED = 0x80090036;
const ERROR_CANCELLED = 0x800704c7;
const NTE_DEVICE_NOT_FOUND = 0x80090035;
const NTE_NOT_SUPPORTED = 0x80090029;
const ERROR_NOT_SUPPORTED = 0x80070032;
const NTE_PERM = 0x80090010;
const E_ACCESSDENIED = 0x80070005;
const NTE_INVALID_PARAMETER = 0x80090027;
const E_INVALIDARG = 0x80070057;
const NTE_EXISTS = 0x8009000f;

function jsonString(s: string): string {
  return "\"" + s.replace(/\\/g, "\\\\").replace(/"/g, "\\\"") + "\"";
}

function buildClientDataJson(type: "webauthn.create" | "webauthn.get", challenge: Uint8Array, rpId: string): Bytes {
  const text = `{"type":${jsonString(type)},"challenge":${jsonString(base64Url(challenge))},"origin":${jsonString("https://" + rpId)},"crossOrigin":false}`;
  return new TextEncoder().encode(text);
}

function base64Url(bytes: Uint8Array): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i]!;
    const b1 = i + 1 < bytes.length ? bytes[i + 1]! : 0;
    const b2 = i + 2 < bytes.length ? bytes[i + 2]! : 0;
    out += alphabet[b0 >> 2]!;
    out += alphabet[((b0 & 3) << 4) | (b1 >> 4)]!;
    if (i + 1 < bytes.length) out += alphabet[((b1 & 15) << 2) | (b2 >> 6)]!;
    if (i + 2 < bytes.length) out += alphabet[b2 & 63]!;
  }
  return out;
}

function isCancelled(hr: number): boolean {
  const u = hr >>> 0;
  return u === NTE_USER_CANCELLED || u === ERROR_CANCELLED;
}

function mapHResult(hr: number, op: string): PlatformError {
  const u = hr >>> 0;
  const errName = readWide(WebAuthNGetErrorName(hr)) ?? ("0x" + u.toString(16));
  const cause = new Error(op + " failed: " + errName + " (0x" + u.toString(16) + ")");
  if (u === NTE_DEVICE_NOT_FOUND || u === NTE_NOT_SUPPORTED || u === ERROR_NOT_SUPPORTED) return new PlatformError("HARDWARE_UNAVAILABLE", cause);
  if (u === NTE_PERM || u === E_ACCESSDENIED) return new PlatformError("PERMISSION_DENIED", cause);
  if (u === NTE_INVALID_PARAMETER || u === E_INVALIDARG) return new PlatformError("UNSUPPORTED_OPTION", cause);
  if (u === NTE_EXISTS) return new PlatformError("SYSTEM_POLICY", cause);
  return new PlatformError("INTERNAL", cause);
}

function ownerHwnd(): bigint {
  const fg = GetForegroundWindow();
  return fg !== 0n ? fg : GetDesktopWindow();
}

function uvValue(v?: Contract.Verification): number {
  switch (v) {
    case "required": return UV_REQUIRED;
    case "preferred": return UV_PREFERRED;
    case "discouraged": return UV_DISCOURAGED;
    default: return UV_ANY;
  }
}

function decodeTransports(mask: number): string[] {
  const out: string[] = [];
  if ((mask & TRANSPORT_USB) !== 0) out.push("usb");
  if ((mask & TRANSPORT_NFC) !== 0) out.push("nfc");
  if ((mask & TRANSPORT_BLE) !== 0) out.push("ble");
  if ((mask & TRANSPORT_INTERNAL) !== 0) out.push("internal");
  if ((mask & TRANSPORT_HYBRID) !== 0) out.push("hybrid");
  return out;
}

function attachmentName(usedTransport: number): string | null {
  if (usedTransport === 0) return null;
  return (usedTransport & TRANSPORT_INTERNAL) !== 0 ? "platform" : "cross-platform";
}

function marshalCredentials(list: readonly Contract.CredentialDescriptor[] | undefined, arena: NativeArena, credTypeBlock: NativeBlock): { count: number; ptr: bigint } {
  if (!list || list.length === 0) return { count: 0, ptr: 0n };
  const arrBlock = arena.array(WEBAUTHN_CREDENTIAL, list.length);
  const view = arrBlock.view();
  const cf = WEBAUTHN_CREDENTIAL.fields;
  for (let i = 0; i < list.length; i++) {
    const item = list[i]!;
    const idBlock = arena.bytes(item.id);
    const off = i * WEBAUTHN_CREDENTIAL.size;
    writeU32(view, off + cf.dwVersion.offset, WEBAUTHN_CREDENTIAL_VERSION);
    writeU32(view, off + cf.cbId.offset, item.id.length);
    writePointer(view, off + cf.pbId.offset, idBlock.address);
    writePointer(view, off + cf.pwszCredentialType.offset, credTypeBlock.address);
  }
  return { count: list.length, ptr: arrBlock.address };
}

export async function available(): Promise<boolean> {
  if (WebAuthNGetApiVersionNumber() < 1) return false;
  const avail = new Uint8Array(4);
  const hr = WebAuthNIsUserVerifyingPlatformAuthenticatorAvailable(avail);
  return hr >= 0 && readU32(avail, 0) !== 0;
}
available satisfies typeof Contract.available;

export async function create(request: Contract.PublicKeyCreationOptions): Promise<Contract.RegistrationCredential | null> {
  if (!request.rp.id || !request.rp.name) {
    throw new PlatformError("UNSUPPORTED_OPTION", new Error("Windows passkeys require rp.id and rp.name"));
  }
  if (request.challenge.length === 0 || request.user.id.length === 0 || request.pubKeyCredParams.length === 0) {
    throw new PlatformError("UNSUPPORTED_OPTION", new Error("create requires challenge, user.id, and pubKeyCredParams"));
  }
  const arena = new NativeArena();
  try {
    const rpId = arena.text(request.rp.id);
    const rpName = arena.text(request.rp.name);
    const rp = arena.struct(WEBAUTHN_RP_ENTITY_INFORMATION, (bytes, fields) => {
      writeU32(bytes, fields.dwVersion.offset, WEBAUTHN_RP_VERSION);
      writePointer(bytes, fields.pwszId.offset, rpId.address);
      writePointer(bytes, fields.pwszName.offset, rpName.address);
    });

    const userId = arena.bytes(request.user.id);
    const userName = arena.text(request.user.name);
    const userDisplay = arena.text(request.user.displayName);
    const user = arena.struct(WEBAUTHN_USER_ENTITY_INFORMATION, (bytes, fields) => {
      writeU32(bytes, fields.dwVersion.offset, WEBAUTHN_USER_VERSION);
      writeU32(bytes, fields.cbId.offset, request.user.id.length);
      writePointer(bytes, fields.pbId.offset, userId.address);
      writePointer(bytes, fields.pwszName.offset, userName.address);
      writePointer(bytes, fields.pwszDisplayName.offset, userDisplay.address);
    });

    const credType = arena.text("public-key");
    const coseArr = arena.array(WEBAUTHN_COSE_CREDENTIAL_PARAMETER, request.pubKeyCredParams.length);
    const coseView = coseArr.view();
    for (let i = 0; i < request.pubKeyCredParams.length; i++) {
      const off = i * WEBAUTHN_COSE_CREDENTIAL_PARAMETER.size;
      writeU32(coseView, off + WEBAUTHN_COSE_CREDENTIAL_PARAMETER.fields.dwVersion.offset, WEBAUTHN_COSE_VERSION);
      writePointer(coseView, off + WEBAUTHN_COSE_CREDENTIAL_PARAMETER.fields.pwszCredentialType.offset, credType.address);
      writeU32(coseView, off + WEBAUTHN_COSE_CREDENTIAL_PARAMETER.fields.lAlg.offset, request.pubKeyCredParams[i]!.alg | 0);
    }
    const coseParams = arena.struct(WEBAUTHN_COSE_CREDENTIAL_PARAMETERS, (bytes, fields) => {
      writeU32(bytes, fields.cCredentialParameters.offset, request.pubKeyCredParams.length);
      writePointer(bytes, fields.pCredentialParameters.offset, coseArr.address);
    });

    const clientDataBytes = buildClientDataJson("webauthn.create", request.challenge, request.rp.id);
    const cdBuf = arena.bytes(clientDataBytes);
    const hashAlg = arena.text("SHA-256");
    const clientData = arena.struct(WEBAUTHN_CLIENT_DATA, (bytes, fields) => {
      writeU32(bytes, fields.dwVersion.offset, WEBAUTHN_CLIENT_DATA_VERSION);
      writeU32(bytes, fields.cbClientDataJSON.offset, clientDataBytes.length);
      writePointer(bytes, fields.pbClientDataJSON.offset, cdBuf.address);
      writePointer(bytes, fields.pwszHashAlgId.offset, hashAlg.address);
    });

    const sel = request.authenticatorSelection;
    const excl = marshalCredentials(request.excludeCredentials, arena, credType);
    const opts = new Uint8Array(WEBAUTHN_AUTHENTICATOR_MAKE_CREDENTIAL_OPTIONS.size);
    const of = WEBAUTHN_AUTHENTICATOR_MAKE_CREDENTIAL_OPTIONS.fields;
    writeU32(opts, of.dwVersion.offset, WEBAUTHN_MAKE_CRED_OPTIONS_V3);
    writeU32(opts, of.dwTimeoutMilliseconds.offset, request.timeout ?? 60000);
    writeU32(opts, of.CredentialList.offset + WEBAUTHN_CREDENTIALS.fields.cCredentials.offset, excl.count);
    writePointer(opts, of.CredentialList.offset + WEBAUTHN_CREDENTIALS.fields.pCredentials.offset, excl.ptr);
    writeU32(opts, of.dwAuthenticatorAttachment.offset,
      sel?.authenticatorAttachment === "platform" ? ATT_PLATFORM : sel?.authenticatorAttachment === "cross-platform" ? ATT_CROSS_PLATFORM : ATT_ANY);
    const reqRk = sel?.requireResidentKey === true || sel?.residentKey === "required";
    writeU32(opts, of.bRequireResidentKey.offset, reqRk ? 1 : 0);
    writeU32(opts, of.bPreferResidentKey.offset, sel?.residentKey === "preferred" ? 1 : 0);
    writeU32(opts, of.dwUserVerificationRequirement.offset, uvValue(sel?.userVerification));
    writeU32(opts, of.dwAttestationConveyancePreference.offset,
      request.attestation === "none" ? ATTEST_NONE : request.attestation === "indirect" ? ATTEST_INDIRECT : request.attestation === "direct" ? ATTEST_DIRECT : ATTEST_ANY);

    const outPtr = new Uint8Array(8);
    const hr = WebAuthNAuthenticatorMakeCredential(ownerHwnd(), rp, user, coseParams, clientData, opts, outPtr);
    if (hr < 0) {
      if (isCancelled(hr)) return null;
      throw mapHResult(hr, "WebAuthNAuthenticatorMakeCredential");
    }

    const attPtr = readPointer(outPtr, 0);
    try {
      const att = toBuffer(attPtr, WEBAUTHN_CREDENTIAL_ATTESTATION.size);
      const af = WEBAUTHN_CREDENTIAL_ATTESTATION.fields;
      const cbCredId = readU32(att, af.cbCredentialId.offset);
      const pbCredId = readPointer(att, af.pbCredentialId.offset);
      const rawId = cbCredId > 0 ? toBuffer(pbCredId, cbCredId).slice() : new Uint8Array(0);
      const cbAttObj = readU32(att, af.cbAttestationObject.offset);
      const pbAttObj = readPointer(att, af.pbAttestationObject.offset);
      const attestationObject = cbAttObj > 0 ? toBuffer(pbAttObj, cbAttObj).slice() : new Uint8Array(0);
      const usedTransport = readU32(att, af.dwUsedTransport.offset);
      const transportsMask = readU32(att, af.dwTransports.offset) || usedTransport;
      return {
        id: base64Url(rawId),
        rawId,
        type: "public-key",
        authenticatorAttachment: attachmentName(usedTransport),
        response: {
          clientDataJSON: clientDataBytes,
          attestationObject,
          transports: decodeTransports(transportsMask),
        },
      };
    } finally {
      if (attPtr !== 0n) WebAuthNFreeCredentialAttestation(attPtr);
    }
  } finally {
    arena.free();
  }
}
create satisfies typeof Contract.create;

export async function authenticate(request: Contract.PublicKeyRequestOptions): Promise<Contract.AuthenticationCredential | null> {
  if (!request.rpId) {
    throw new PlatformError("UNSUPPORTED_OPTION", new Error("Windows authenticate requires rpId"));
  }
  if (request.challenge.length === 0) {
    throw new PlatformError("UNSUPPORTED_OPTION", new Error("authenticate requires a non-empty challenge"));
  }
  const arena = new NativeArena();
  try {
    const clientDataBytes = buildClientDataJson("webauthn.get", request.challenge, request.rpId);
    const cdBuf = arena.bytes(clientDataBytes);
    const hashAlg = arena.text("SHA-256");
    const clientData = arena.struct(WEBAUTHN_CLIENT_DATA, (bytes, fields) => {
      writeU32(bytes, fields.dwVersion.offset, WEBAUTHN_CLIENT_DATA_VERSION);
      writeU32(bytes, fields.cbClientDataJSON.offset, clientDataBytes.length);
      writePointer(bytes, fields.pbClientDataJSON.offset, cdBuf.address);
      writePointer(bytes, fields.pwszHashAlgId.offset, hashAlg.address);
    });

    const credType = arena.text("public-key");
    const allow = marshalCredentials(request.allowCredentials, arena, credType);
    const opts = new Uint8Array(WEBAUTHN_AUTHENTICATOR_GET_ASSERTION_OPTIONS.size);
    const of = WEBAUTHN_AUTHENTICATOR_GET_ASSERTION_OPTIONS.fields;
    writeU32(opts, of.dwVersion.offset, WEBAUTHN_GET_ASSERTION_OPTIONS_V4);
    writeU32(opts, of.dwTimeoutMilliseconds.offset, request.timeout ?? 60000);
    writeU32(opts, of.CredentialList.offset + WEBAUTHN_CREDENTIALS.fields.cCredentials.offset, allow.count);
    writePointer(opts, of.CredentialList.offset + WEBAUTHN_CREDENTIALS.fields.pCredentials.offset, allow.ptr);
    writeU32(opts, of.dwUserVerificationRequirement.offset, uvValue(request.userVerification));

    const outPtr = new Uint8Array(8);
    const hr = WebAuthNAuthenticatorGetAssertion(ownerHwnd(), wide(request.rpId), clientData, opts, outPtr);
    if (hr < 0) {
      if (isCancelled(hr)) return null;
      throw mapHResult(hr, "WebAuthNAuthenticatorGetAssertion");
    }

    const asrtPtr = readPointer(outPtr, 0);
    try {
      const asrt = toBuffer(asrtPtr, WEBAUTHN_ASSERTION.size);
      const af = WEBAUTHN_ASSERTION.fields;
      const cf = WEBAUTHN_CREDENTIAL.fields;
      const cbCredId = readU32(asrt, af.Credential.offset + cf.cbId.offset);
      const pbCredId = readPointer(asrt, af.Credential.offset + cf.pbId.offset);
      const rawId = cbCredId > 0 ? toBuffer(pbCredId, cbCredId).slice() : new Uint8Array(0);
      const cbAuth = readU32(asrt, af.cbAuthenticatorData.offset);
      const pbAuth = readPointer(asrt, af.pbAuthenticatorData.offset);
      const authenticatorData = cbAuth > 0 ? toBuffer(pbAuth, cbAuth).slice() : new Uint8Array(0);
      const cbSig = readU32(asrt, af.cbSignature.offset);
      const pbSig = readPointer(asrt, af.pbSignature.offset);
      const signature = cbSig > 0 ? toBuffer(pbSig, cbSig).slice() : new Uint8Array(0);
      const cbUser = readU32(asrt, af.cbUserId.offset);
      const pbUser = readPointer(asrt, af.pbUserId.offset);
      const userHandle = cbUser > 0 ? toBuffer(pbUser, cbUser).slice() : null;
      const usedTransport = readU32(asrt, af.dwUsedTransport.offset);
      return {
        id: base64Url(rawId),
        rawId,
        type: "public-key",
        authenticatorAttachment: attachmentName(usedTransport),
        response: {
          clientDataJSON: clientDataBytes,
          authenticatorData,
          signature,
          userHandle,
        },
      };
    } finally {
      if (asrtPtr !== 0n) WebAuthNFreeAssertion(asrtPtr);
    }
  } finally {
    arena.free();
  }
}
authenticate satisfies typeof Contract.authenticate;

async function respond(op: Operation): Promise<void> {
  const port = parentPort!;
  try {
    const value = op.kind === "available" ? await available()
      : op.kind === "create" ? await create(op.request) : await authenticate(op.request);
    port.postMessage({ value });
  } catch (error) {
    port.postMessage({ error: error instanceof PlatformError ? error.code : "INTERNAL", detail: String(error) });
  } finally {
    port.close();
  }
}

void respond(workerData as Operation);
