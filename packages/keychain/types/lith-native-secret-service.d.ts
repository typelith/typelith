// Generated from the liblith.a manifest (lith driver, driver/project/app-modules.ts). Do not edit.
declare module "lith:native:secret-service" {
  export type Sealed = {
    parameters: ArrayBuffer;
    value: ArrayBuffer;
  }
  function __project$Sealed(v0: ArrayBuffer, v1: ArrayBuffer): Sealed;
  export class Cipher {
    private constructor();
    close(): void;
    decrypt(parameters: (ArrayBuffer | Uint8Array), value: (ArrayBuffer | Uint8Array)): Uint8Array;
    encrypt(bytes: (ArrayBuffer | Uint8Array)): Sealed;
  }
  export class Handshake {
    private constructor();
    close(): void;
    finish(peer: (ArrayBuffer | Uint8Array)): Cipher;
    publicKey(): Uint8Array;
  }
  export function start(): Handshake;
}
