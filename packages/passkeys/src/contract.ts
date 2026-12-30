import type { Bytes } from "@lapisui/capability-types";

export type AuthenticatorTransport = "ble" | "hybrid" | "internal" | "nfc" | "usb";
export type Verification = "required" | "preferred" | "discouraged";

export interface CredentialDescriptor {
  type: "public-key";
  id: Uint8Array;
  transports?: AuthenticatorTransport[];
}
export interface PublicKeyCreationOptions {
  challenge: Uint8Array;
  rp: { id?: string; name: string };
  user: { id: Uint8Array; name: string; displayName: string };
  pubKeyCredParams: { type: "public-key"; alg: number }[];
  timeout?: number;
  excludeCredentials?: CredentialDescriptor[];
  authenticatorSelection?: {
    authenticatorAttachment?: "platform" | "cross-platform";
    residentKey?: Verification;
    requireResidentKey?: boolean;
    userVerification?: Verification;
  };
  attestation?: "none" | "indirect" | "direct" | "enterprise";
}
export interface PublicKeyRequestOptions {
  challenge: Uint8Array;
  rpId?: string;
  timeout?: number;
  allowCredentials?: CredentialDescriptor[];
  userVerification?: Verification;
}

interface Credential {
  id: string;
  rawId: Bytes;
  type: "public-key";
  authenticatorAttachment: string | null;
}
export interface RegistrationCredential extends Credential {
  response: {
    clientDataJSON: Bytes;
    attestationObject: Bytes;
    transports?: string[];
  };
}
export interface AuthenticationCredential extends Credential {
  response: {
    clientDataJSON: Bytes;
    authenticatorData: Bytes;
    signature: Bytes;
    userHandle: Bytes | null;
  };
}

export type * from "./operations.d.ts";
