// Secret Service sessions: `OpenSession` with `plain` or `dh-ietf1024-sha256-aes128-cbc-pkcs7`, the key kept in
// Rust (crates/lith-dbus-export secret.rs over lith-core's platform::secret_service). A generated `org.freedesktop.Secret.*` module
// carries the `Secret` struct `(oayays)`; this class makes its `parameters` and `value` members for a plaintext and opens them.
import { DBusSecretSession } from "lith:native:dbus";

export const SECRET_PLAIN = "plain";
export const SECRET_DH = "dh-ietf1024-sha256-aes128-cbc-pkcs7";
export type SecretAlgorithm = typeof SECRET_PLAIN | typeof SECRET_DH;

/** The `parameters` and `value` members of a `Secret` (with the session's `path` and a content type they are the whole struct). */
export interface SealedSecret {
  readonly parameters: Uint8Array;
  readonly value: Uint8Array;
}

export class SecretSession implements Disposable {
  private native: DBusSecretSession | null;
  /** The session's object path: the first member of every `Secret` made for it. */
  readonly path: string;
  readonly algorithm: SecretAlgorithm;
  /** Wraps an opened native session (`DBusTransport.openSecretSession` makes one). */
  constructor(native: DBusSecretSession) {
    this.native = native;
    this.path = native.path();
    this.algorithm = native.algorithm() as SecretAlgorithm;
  }
  private session(): DBusSecretSession {
    if (this.native === null) throw new Error("secret session: closed");
    return this.native;
  }
  /** A plaintext as a `Secret`'s members: a fresh IV and the ciphertext (DH), or nothing and the bytes themselves (plain). */
  encrypt(plaintext: Uint8Array): SealedSecret {
    const b = this.session().encrypt(plaintext);
    const n = new DataView(b.buffer, b.byteOffset, b.byteLength).getUint32(0, true);
    return { parameters: b.slice(4, 4 + n), value: b.slice(4 + n) };
  }
  /** The plaintext of a `Secret`'s `parameters` and `value`; a wrong IV, a damaged ciphertext or a bad pad throws. */
  decrypt(parameters: Uint8Array, value: Uint8Array): Uint8Array {
    return this.session().decrypt(parameters, value);
  }
  /** `org.freedesktop.Secret.Session.Close`, not waited for; the session is unusable afterwards. */
  close(): void {
    const n = this.native;
    this.native = null;
    if (n !== null) n.close();
  }
  [Symbol.dispose](): void { this.close(); }
}
