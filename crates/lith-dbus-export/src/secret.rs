//! Secret Service session negotiation (freedesktop Secret Service API 0.2, section 7): `OpenSession` with
//! the `plain` algorithm (the secret travels in clear over the bus: for a service that offers nothing better) or
//! `dh-ietf1024-sha256-aes128-cbc-pkcs7` (Diffie-Hellman over RFC 2409 group 2, HKDF-SHA256 to an AES-128 key,
//! AES-CBC with a fresh IV per secret). The key-exchange and the cipher are in
//! `secret_service` (the one place that holds them, with the zeroizing key); this module is the D-Bus
//! negotiation around it and the `(oayays)` shape of a `Secret`.
use lith_dbus::client::Client;
use lith_dbus::wire::Value;
use lith_dbus::{Error, Message, Result};
use crate::secret_service as core;

pub use core::Zeroizing;

pub const SERVICE: &str = "org.freedesktop.Secret.Service";
pub const SERVICE_PATH: &str = "/org/freedesktop/secrets";
pub const PLAIN: &str = "plain";
pub const DH: &str = core::ALGORITHM;

/// An open session: its object path on the service and, for the DH algorithm, the negotiated cipher.
pub struct SecretSession {
    path: String,
    cipher: Option<core::Session>,
}

fn crypto(e: core::Error) -> Error {
    Error::Invalid(format!("secret service session: {e:?}"))
}

impl SecretSession {
    /// `OpenSession(algorithm, input)` on `destination` (`org.freedesktop.secrets`): one round trip.
    pub async fn open(client: &Client, destination: &str, algorithm: &str) -> Result<SecretSession> {
        let (handshake, input) = match algorithm {
            PLAIN => (None, Value::str("")),
            DH => {
                let (h, public) = core::Handshake::start().map_err(crypto)?;
                (Some(h), Value::Array(lith_dbus::sig::Sig::Byte, public.iter().map(|b| Value::Byte(*b)).collect()))
            }
            other => return Err(Error::Unsupported(format!("secret service algorithm \"{other}\""))),
        };
        let call = Message::method_call(Some(destination), SERVICE_PATH, Some(SERVICE), "OpenSession").with_values(&[Value::str(algorithm), Value::variant(input)])?;
        let reply = client.call(call).await?;
        let values = reply.values()?;
        let [Value::Variant(output), Value::Path(path)] = values.as_slice() else {
            return Err(Error::Wire(format!("OpenSession answered ({}), not (vo)", reply.signature)));
        };
        let cipher = match handshake {
            None => None,
            Some(h) => {
                let Value::Array(_, items) = &**output else { return Err(Error::Wire("OpenSession's DH output is not a byte array".into())) };
                let peer: Vec<u8> = items.iter().map(|v| if let Value::Byte(b) = v { *b } else { 0 }).collect();
                Some(h.finish(&peer).map_err(crypto)?)
            }
        };
        Ok(SecretSession { path: path.clone(), cipher })
    }

    /// The session's object path (the first member of a `Secret`).
    pub fn path(&self) -> &str {
        &self.path
    }

    /// The algorithm in use.
    pub fn algorithm(&self) -> &'static str {
        if self.cipher.is_some() { DH } else { PLAIN }
    }

    /// A value as a `Secret`'s `(parameters, value)`: the IV and the ciphertext (DH), or nothing and the value itself (plain).
    pub fn encrypt(&self, value: &[u8]) -> Result<(Vec<u8>, Vec<u8>)> {
        match &self.cipher {
            None => Ok((Vec::new(), value.to_vec())),
            Some(c) => c.encrypt(value).map(|(iv, data)| (iv.to_vec(), data)).map_err(crypto),
        }
    }

    /// The value of a `Secret`'s `(parameters, value)`.
    pub fn decrypt(&self, parameters: &[u8], value: &[u8]) -> Result<Zeroizing<Vec<u8>>> {
        match &self.cipher {
            None => Ok(Zeroizing::new(value.to_vec())),
            Some(c) => c.decrypt(parameters, value).map_err(crypto),
        }
    }

    /// The `(oayays)` value of `value` for this session.
    pub fn seal(&self, value: &[u8], content_type: &str) -> Result<Value> {
        let (parameters, data) = self.encrypt(value)?;
        let bytes = |b: Vec<u8>| Value::Array(lith_dbus::sig::Sig::Byte, b.into_iter().map(Value::Byte).collect());
        Ok(Value::Struct(vec![Value::Path(self.path.clone()), bytes(parameters), bytes(data), Value::str(content_type)]))
    }

    /// The plaintext of an `(oayays)` `Secret` that belongs to this session.
    pub fn open_secret(&self, secret: &Value) -> Result<Zeroizing<Vec<u8>>> {
        let Value::Struct(f) = secret else { return Err(Error::Wire("a Secret is a struct".into())) };
        let [Value::Path(path), Value::Array(_, params), Value::Array(_, data), Value::Str(_)] = f.as_slice() else {
            return Err(Error::Wire("a Secret is (oayays)".into()));
        };
        if path != &self.path {
            return Err(Error::Invalid(format!("the Secret belongs to session {path}, not {}", self.path)));
        }
        let b = |items: &[Value]| items.iter().map(|v| if let Value::Byte(x) = v { *x } else { 0 }).collect::<Vec<u8>>();
        self.decrypt(&b(params), &b(data))
    }

    /// Sends `org.freedesktop.Secret.Session.Close` and does not wait: the caller is done with the session whatever the service answers,
    /// and it ends with the connection at the latest.
    pub fn close(&self, client: &Client, destination: &str) {
        drop(client.call(Message::method_call(Some(destination), &self.path, Some("org.freedesktop.Secret.Session"), "Close")));
    }
}
