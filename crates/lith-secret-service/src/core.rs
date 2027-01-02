//! Secret Service key exchange and cipher (freedesktop Secret Service API 0.2, section 7):
//! `dh-ietf1024-sha256-aes128-cbc-pkcs7` (Diffie-Hellman over RFC 2409 group 2, HKDF-SHA256 to an AES-128 key,
//! AES-CBC with PKCS7 padding and a fresh 16-byte IV per secret). The D-Bus caller owns the session object path
//! and connection; this module never negotiates `plain` or exposes the session key.
use aes::cipher::{block_padding::Pkcs7, BlockDecryptMut, BlockEncryptMut, KeyIvInit};
use crypto_bigint::{impl_modulus, modular::constant_mod::Residue, Encoding, U1024};
pub use zeroize::Zeroizing;

pub const ALGORITHM: &str = "dh-ietf1024-sha256-aes128-cbc-pkcs7";

// RFC 2409 group 2. Used exclusively for interoperability with Secret Service.
impl_modulus!(Group, U1024, concat!(
    "FFFFFFFFFFFFFFFFC90FDAA22168C234C4C6628B80DC1CD129024E088A67CC74",
    "020BBEA63B139B22514A08798E3404DDEF9519B3CD3A431B302B0A6DF25F1437",
    "4FE1356D6D51C245E485B576625E7EC6F44C42E9A637ED6B0BFF5CB6F406B7ED",
    "EE386BFB5A899FA5AE9F24117C4B1FE649286651ECE65381FFFFFFFFFFFFFFFF"
));
type Element = Residue<Group, { U1024::LIMBS }>;

#[derive(Debug, PartialEq, Eq)]
pub enum Error { Random, InvalidPeer, InvalidSecret }

pub struct Handshake(Zeroizing<U1024>);
pub struct Session(Zeroizing<[u8; 16]>);

impl Handshake {
    /// Send the returned public value as the `ay` variant of `OpenSession`.
    pub fn start() -> Result<(Self, [u8; 128]), Error> {
        let mut bytes = Zeroizing::new([0u8; 128]);
        getrandom::fill(&mut bytes[96..]).map_err(|_| Error::Random)?;
        bytes[96] |= 0x80;
        let private = Zeroizing::new(U1024::from_be_slice(&bytes[..]));
        let public = Element::new(&U1024::from(2u8)).pow(&private).retrieve();
        Ok((Self(private), public.to_be_bytes()))
    }

    /// Consume the ephemeral exponent once. Short unsigned big-endian
    /// encodings are valid. HKDF always sees the full 128-byte shared value.
    pub fn finish(self, peer: &[u8]) -> Result<Session, Error> {
        use crypto_bigint::modular::constant_mod::ResidueParams;
        if peer.is_empty() || peer.len() > 128 { return Err(Error::InvalidPeer); }
        let mut padded = [0; 128];
        padded[128 - peer.len()..].copy_from_slice(peer);
        let y = U1024::from_be_bytes(padded);
        if y <= U1024::ONE || y >= Group::MODULUS { return Err(Error::InvalidPeer); }
        let base = Element::new(&y);
        if base.pow(&Group::MODULUS.shr_vartime(1)) != Element::ONE { return Err(Error::InvalidPeer); }
        let shared = Zeroizing::new(base.pow(&self.0).retrieve().to_be_bytes());
        let mut key = Zeroizing::new([0; 16]);
        hkdf::Hkdf::<sha2::Sha256>::new(None, &shared[..]).expand(&[], &mut key[..]).expect("16-byte HKDF");
        Ok(Session(key))
    }
}

impl Session {
    /// Secret parameters and value, respectively. Use a fresh IV for each value.
    pub fn encrypt(&self, value: &[u8]) -> Result<([u8; 16], Vec<u8>), Error> {
        let mut iv = [0; 16];
        getrandom::fill(&mut iv).map_err(|_| Error::Random)?;
        let mut buf = vec![0; value.len() + 16];
        buf[..value.len()].copy_from_slice(value);
        let n = cbc::Encryptor::<aes::Aes128>::new((&*self.0).into(), (&iv).into())
            .encrypt_padded_mut::<Pkcs7>(&mut buf, value.len()).expect("one block of padding space").len();
        buf.truncate(n);
        Ok((iv, buf))
    }

    pub fn decrypt(&self, parameters: &[u8], value: &[u8]) -> Result<Zeroizing<Vec<u8>>, Error> {
        let mut buf = Zeroizing::new(value.to_vec());
        let n = cbc::Decryptor::<aes::Aes128>::new_from_slices(&self.0[..], parameters)
            .map_err(|_| Error::InvalidSecret)?.decrypt_padded_mut::<Pkcs7>(&mut buf)
            .map_err(|_| Error::InvalidSecret)?.len();
        buf.truncate(n);
        Ok(buf)
    }
}

#[test]
fn session_round_trip_and_invalid_inputs() {
    let (a, x) = Handshake::start().unwrap();
    let (b, y) = Handshake::start().unwrap();
    let a = a.finish(&y).unwrap();
    let b = b.finish(&x).unwrap();
    for plain in [&b""[..], b"binary\0", &[3; 16]] {
        let (iv, data) = a.encrypt(plain).unwrap();
        assert_eq!(&b.decrypt(&iv, &data).unwrap()[..], plain);
        assert_eq!(data.len(), (plain.len() / 16 + 1) * 16);
        assert!(b.decrypt(&iv[1..], &data).is_err());
        assert!(b.decrypt(&iv, &data[1..]).is_err());
    }
    for invalid in [&[][..], &[0], &[1], &[255; 128], &[2; 129]] {
        assert!(Handshake::start().unwrap().0.finish(invalid).is_err());
    }
}

#[test]
fn short_peer_is_padded_before_hkdf() {
    // Independent RFC 5869 vector: g=2, x=2, peer=2, IKM=00..04 (128 bytes).
    let session = Handshake(Zeroizing::new(U1024::from(2u8))).finish(&[2]).unwrap();
    assert_eq!(*session.0, [54, 119, 3, 15, 169, 49, 175, 173, 178, 230, 81, 15, 53, 231, 152, 121]);
}
