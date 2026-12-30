# @lapisui/keychain

The entry `@lapisui/keychain` stores secrets, `@lapisui/keychain/biometric` stores items that need the user's presence, and `@lapisui/keychain/signing` signs with a key of the device. The [platform table](../../docs/platforms/overview.md) lists where each works. The rest of this document describes signing.

Each device creates its own ECDSA P-256 key. Register the public point with the server that checks the signature. The package never returns private bytes or a signing handle.

- `createSigningKey(id)` returns the existing key or creates one. Concurrent creates share the winner. `getSigningKey(id)` returns `null` when absent.
- Both return only `{ publicKey, protection }`. The public point is `04 || X || Y` (65 bytes).
- `sign(id, data)` hashes the original message with SHA-256 and returns `r || s` (two 32-byte big-endian integers). Framing for a protocol belongs to the caller.
- `deleteSigningKey(id)` also succeeds for a missing id. Deleting and creating again requires registering the new point.
- Retry `LOCKED` after unlocking. Signing with a missing or unusable key reports `KEY_INVALIDATED`. `UNSUPPORTED_OS` means the required facility is unavailable. User refusal remains distinct.

| Platform | Storage and signer | Protection |
| --- | --- | --- |
| Android 28+ | App-private AndroidKeyStore signs while unlocked, without per-use authentication. StrongBox is tried first, then the default provider. | `hardware` for secure hardware, otherwise `system` (including emulators) |
| Windows | Per-user CNG key named for the executable, export policy zero. The platform provider signs with the TPM when available, otherwise the software KSP signs. | `hardware` or `system` |
| Linux | The default Secret Service collection stores PKCS#8 under `org.lapis.keychain.SigningKey`, scoped by sandbox id or program name. This package imports it into Web Crypto, wipes the buffer and signs. A locked collection must be unlocked first. | `keychain` |
| Web | The origin's IndexedDB stores a non-extractable private CryptoKey. Browser Web Crypto signs. The browser may delete site data, including the key. | `system` |
| macOS | Types only. Calls reject with `NOT_IMPLEMENTED`. | — |
| iOS | Not supported yet, planned. Calls reject with `NOT_IMPLEMENTED`. | — |

There is no application backup, sync or file fallback. Use a local, unsynced keyring and browser profile. Secret Service and IndexedDB do not let this package exclude data from external backups or enforce a screen lock. On Linux the keyring's access policy governs other clients of the same user.
