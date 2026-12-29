import type { PublicKeyCreationOptions, RegistrationCredential, PublicKeyRequestOptions, AuthenticationCredential } from "./contract.ts";

// Android needs API 34 and a credential provider. Windows ignores residentKey: "preferred". iOS and macOS reject with NOT_IMPLEMENTED,
// Linux has no authenticator API: isPasskeySupported is false and the others reject with UNSUPPORTED_OS.
export declare function isPasskeySupported(): Promise<boolean>;
export declare function createPasskey(request: PublicKeyCreationOptions): Promise<RegistrationCredential>;
export declare function authenticatePasskey(request: PublicKeyRequestOptions): Promise<AuthenticationCredential>;
