//! `lith:native:secret-service`: Diffie-Hellman key exchange and AES-128-CBC cipher for the freedesktop
//! Secret Service (`@lapisui/keychain` on Linux). No D-Bus code lives here: TypeScript talks to the service
//! over `dbus` of `lith:ffi`, while the ephemeral exponent and the session key stay in Rust and are wiped
//! on `close` or drop.
//!
//! The user's staticlib must name this crate (`pub use lith_secret_service;`, as `lith-prebuild` does on
//! Linux), otherwise rustc drops the manifest entries.
#![forbid(unsafe_code)]
#![cfg(target_os = "linux")]

pub mod core;

use lith::{OwnedBytes, Pinned, Scope, SysError};

lith::native_module!(name = "secret-service", owner = "@lapisui/keychain");

fn failure(e: core::Error) -> lith::Error {
    let (code, message) = match e {
        core::Error::Random => ("EIO", "secret service random generator failed"),
        core::Error::InvalidPeer => ("EINVAL", "secret service peer public key is invalid"),
        core::Error::InvalidSecret => ("EINVAL", "secret service ciphertext could not be decrypted"),
    };
    SysError::new(code, "secret-service", message).into()
}

fn closed(what: &str) -> lith::Error {
    SysError::new("EINVAL", "secret-service", format!("secret service {what} is closed")).into()
}

/// Encrypted payload for a Secret Service `Secret` struct `(oayays)`.
#[lith::record]
pub struct Sealed {
    pub parameters: OwnedBytes,
    pub value: OwnedBytes,
}

/// Starts a `dh-ietf1024-sha256-aes128-cbc-pkcs7` handshake with a fresh ephemeral key pair.
#[lith::export]
pub fn start(scope: &mut Scope<'_>) -> lith::Result<Pinned<Handshake>> {
    let (inner, public) = core::Handshake::start().map_err(failure)?;
    Handshake { inner: Some(inner), public }.into_managed(scope)?.pin()
}

/// Ephemeral DH handshake; `finish` or `close` consumes and wipes the private exponent.
#[lith::class]
#[repr(C)]
pub struct Handshake {
    inner: Option<core::Handshake>,
    public: [u8; 128],
}

#[lith::methods]
impl Handshake {
    /// The 128-byte big-endian public value for `OpenSession`.
    pub fn public_key(&self) -> Vec<u8> {
        self.public.to_vec()
    }

    /// Derives the AES-128 session cipher from the peer's public value and wipes the private exponent.
    #[lith(receiver)]
    pub fn finish(this: Pinned<Handshake>, scope: &mut Scope<'_>, peer: &[u8]) -> lith::Result<Pinned<Cipher>> {
        let session = this.get(scope)?.with_mut(scope, |h| {
            let inner = h.inner.take().ok_or_else(|| closed("handshake"))?;
            inner.finish(peer).map_err(failure)
        })??;
        Cipher { inner: Some(session) }.into_managed(scope)?.pin()
    }

    /// Wipes the ephemeral private exponent.
    pub fn close(&mut self) {
        self.inner = None;
    }
}

/// Negotiated AES-128-CBC-PKCS7 session cipher; `close` or drop wipes the key.
#[lith::class]
#[repr(C)]
pub struct Cipher {
    inner: Option<core::Session>,
}

#[lith::methods]
impl Cipher {
    /// Encrypts `bytes` with a fresh 16-byte IV and returns `{ parameters, value }`.
    #[lith(record)]
    pub fn encrypt(&self, bytes: &[u8]) -> lith::Result<Sealed> {
        let session = self.inner.as_ref().ok_or_else(|| closed("cipher"))?;
        let (iv, value) = session.encrypt(bytes).map_err(failure)?;
        Ok(Sealed { parameters: OwnedBytes::from_vec(iv.to_vec()), value: OwnedBytes::from_vec(value) })
    }

    /// Decrypts a Secret's `(parameters, value)` into plaintext bytes.
    pub fn decrypt(&self, parameters: &[u8], value: &[u8]) -> lith::Result<Vec<u8>> {
        let session = self.inner.as_ref().ok_or_else(|| closed("cipher"))?;
        let plain = session.decrypt(parameters, value).map_err(failure)?;
        Ok(plain.to_vec())
    }

    /// Wipes the AES-128 session key.
    pub fn close(&mut self) {
        self.inner = None;
    }
}

#[test]
fn close_wipes_handshake_and_cipher() {
    let (h, public) = core::Handshake::start().unwrap();
    let mut handshake = Handshake { inner: Some(h), public };
    assert_eq!(handshake.public_key().len(), 128);
    handshake.close();
    assert!(handshake.inner.is_none());

    let (a, x) = core::Handshake::start().unwrap();
    let (b, y) = core::Handshake::start().unwrap();
    let mut cipher = Cipher { inner: Some(a.finish(&y).unwrap()) };
    let peer = Cipher { inner: Some(b.finish(&x).unwrap()) };
    let (iv, data) = cipher.inner.as_ref().unwrap().encrypt(b"hunter2").unwrap();
    assert_ne!(&data[..], b"hunter2");
    assert_eq!(peer.decrypt(&iv, &data).unwrap(), b"hunter2");
    assert!(peer.decrypt(&iv[..4], &data).is_err(), "short IV is refused");
    cipher.close();
    assert!(cipher.decrypt(&iv, &data).is_err(), "closed cipher refuses decrypt");
    assert!(cipher.encrypt(b"x").is_err(), "closed cipher refuses encrypt");
}
