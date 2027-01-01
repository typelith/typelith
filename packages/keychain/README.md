# @lapisui/keychain

The entry `@lapisui/keychain` stores secrets, `@lapisui/keychain/biometric` stores items that need the user's presence, and `@lapisui/keychain/signing` signs with a key of the device. The [platform table](../../docs/platforms/overview.md) lists where each works. All three entries report failures as `PlatformError`.

## Passwords and bytes

Choose a nonempty account. Items are keyed by service and account. The default service is the application id on Android, sandbox id or program name on Linux, executable name on Windows, and bundle id or executable name on macOS. A missing read returns `null` and a missing delete succeeds.

Desktop stores open at login. They accept `afterFirstUnlock` and `afterFirstUnlockThisDeviceOnly`. Both `whenUnlocked` and `whenUnlockedThisDeviceOnly` reject with `UNSUPPORTED_OPTION` because a screen lock may leave the store open. Android uses an unlocked-device key for those two classes and stores ciphertext outside backups. The choice applies when writing an item. Android remembers the key on later reads.

macOS uses generic passwords in the default file-based keychain, normally the login keychain. With `interaction: "deny"`, a locked keychain gives `LOCKED` and an item that needs approval in an unlocked keychain gives `PERMISSION_DENIED`. Cancellation gives `USER_CANCELLED` and failed authorization gives `PERMISSION_DENIED`.

On macOS, synchronous keychain calls block the program thread while the system waits for an answer, so try `interaction: "deny"` first if the interface must stay responsive.

On macOS and Windows the biometric entry asks for Touch ID or Windows Hello before every operation under a separate service. Denying interaction rejects with `PERMISSION_DENIED`. This prompt belongs to the package. The underlying item has ordinary access controls and another client with access can read it without this prompt. Android binds biometric authentication to the encryption key.

## Signing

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
| macOS | The default file-based keychain stores PKCS#8 scoped by bundle id or executable name. Web Crypto signs. The keychain must already be unlocked. macOS may ask for access if the item's access list does not recognize the app, for example after an update without a stable code signature. | `keychain` |
| iOS | Not supported yet, planned. Calls reject with `NOT_IMPLEMENTED`. | — |

There is no application backup, sync or file fallback. Use a local, unsynced keyring and browser profile. Secret Service and IndexedDB do not let this package exclude data from external backups or enforce a screen lock. On Linux the keyring's access policy governs other clients of the same user.
