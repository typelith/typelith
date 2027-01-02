import type { PublicKeyCreationOptions, RegistrationCredential, PublicKeyRequestOptions, AuthenticationCredential } from "./contract.ts";

// Android needs API 34 and a credential provider. Windows ignores residentKey: "preferred". iOS and macOS reject with NOT_IMPLEMENTED,
// Linux has no authenticator API: available is false and the others reject with UNSUPPORTED_OS.
export declare function available(): Promise<boolean>;
export declare function create(request: PublicKeyCreationOptions): Promise<RegistrationCredential | null>;
export declare function authenticate(request: PublicKeyRequestOptions): Promise<AuthenticationCredential | null>;
