import type * as Contract from "../contract.ts";
import { PlatformError } from "@lapisui/capability-types";

function supported() {
  return typeof PublicKeyCredential !== "undefined" &&
    typeof globalThis.navigator?.credentials?.create === "function" &&
    typeof navigator.credentials.get === "function";
}

export async function available() {
  return supported();
}
available satisfies typeof Contract.available;

function descriptor(item: Contract.CredentialDescriptor) {
  return { ...item, id: new Uint8Array(item.id) };
}

async function credential(call: () => Promise<Credential | null>) {
  if (!supported()) throw new PlatformError("UNSUPPORTED_OS");
  let result;
  try {
    result = await call();
  } catch (error) {
    const name = error instanceof Error ? error.name : "";
    if (name === "AbortError") return null;
    if (name === "NotSupportedError") throw new PlatformError("UNSUPPORTED_OPTION", error);
    if (name === "NotAllowedError" || name === "SecurityError") throw new PlatformError("PERMISSION_DENIED", error);
    // create() with a credential of excludeCredentials in the authenticator
    if (name === "InvalidStateError") throw new PlatformError("SYSTEM_POLICY", error);
    throw new PlatformError("INTERNAL", error);
  }
  if (!result) return null;
  if (!(result instanceof PublicKeyCredential)) throw new PlatformError("CORRUPT");
  return {
    id: result.id, rawId: new Uint8Array(result.rawId), type: "public-key" as const,
    authenticatorAttachment: result.authenticatorAttachment ?? null, response: result.response,
  };
}

export async function create(request: Contract.PublicKeyCreationOptions) {
  const result = await credential(() => navigator.credentials.create({ publicKey: {
    ...request, challenge: new Uint8Array(request.challenge),
    user: { ...request.user, id: new Uint8Array(request.user.id) },
    excludeCredentials: request.excludeCredentials?.map(descriptor) ?? [],
  } }));
  if (result === null) return null;
  const response = result.response as AuthenticatorAttestationResponse;
  return { ...result, response: {
    clientDataJSON: new Uint8Array(response.clientDataJSON),
    attestationObject: new Uint8Array(response.attestationObject),
    transports: response.getTransports?.(),
  } };
}
create satisfies typeof Contract.create;

export async function authenticate(request: Contract.PublicKeyRequestOptions) {
  const result = await credential(() => navigator.credentials.get({ publicKey: {
    ...request, challenge: new Uint8Array(request.challenge),
    allowCredentials: request.allowCredentials?.map(descriptor) ?? [],
  } }));
  if (result === null) return null;
  const response = result.response as AuthenticatorAssertionResponse;
  return { ...result, response: {
    clientDataJSON: new Uint8Array(response.clientDataJSON),
    authenticatorData: new Uint8Array(response.authenticatorData),
    signature: new Uint8Array(response.signature),
    userHandle: response.userHandle == null ? null : new Uint8Array(response.userHandle),
  } };
}
authenticate satisfies typeof Contract.authenticate;
