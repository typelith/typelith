//! `TextDecoder` for the WHATWG Encoding Standard's legacy encodings (packages/std/src/text/text-encoding.ts): the labels
//! table, the single-byte / CJK / UTF-16 decoders and their `fatal` / `ignoreBOM` / `stream` behavior, all from
//! `encoding_rs` (the Encoding Standard's reference implementation in Rust). UTF-8 is not decoded here: std keeps its
//! own path (a runtime entry, object/text_codec.rs). `TextEncoder` stays UTF-8 only, as in the standard.
#![forbid(unsafe_code)]

use crate::{OwnedBytes, SysError};
use encoding_rs::{Decoder, DecoderResult, Encoding as Charset};
use parking_lot::Mutex;

struct Codec<T> {
    value: T,
    broken: bool,
}

impl<T> Codec<T> {
    fn new(value: T) -> Self { Self { value, broken: false } }

    // Only an unwind leaves the codec unusable. Normal errors remain recoverable.
    fn run<R>(&mut self, op: &'static str, f: impl FnOnce(&mut T) -> Result<R, SysError>) -> Result<R, SysError> {
        if self.broken { return Err(SysError::new("EIO", op, "Codec state poisoned")); }
        self.broken = true;
        let result = f(&mut self.value);
        self.broken = false;
        result
    }
}

/// One `TextDecoder`'s native half: the encoding, its options and the decoder carrying the pending sequence.
#[lith::class]
#[repr(C)]
pub struct LegacyDecoder {
    encoding: &'static Charset,
    fatal: bool,
    ignore_bom: bool,
    decoder: Mutex<Codec<Decoder>>,
}

fn new_decoder(encoding: &'static Charset, ignore_bom: bool) -> Decoder {
    // ignoreBOM: false strips the encoding's own BOM at the start of a stream (UTF-16 only here); true keeps it.
    if ignore_bom { encoding.new_decoder_without_bom_handling() } else { encoding.new_decoder_with_bom_removal() }
}

#[lith::class]
#[repr(C)]
pub struct Encoding {}

#[lith::class]
#[repr(C)]
pub struct TextCodec {
    charset: &'static Charset,
    state: Mutex<Codec<encoding_rs::Encoder>>,
}
lith_core::native_by_value!(TextCodec, LegacyDecoder);

fn charset(name: &str) -> Result<&'static Charset, SysError> {
    Charset::for_label_no_replacement(name.as_bytes())
        .ok_or_else(|| SysError::new("EINVAL", "encoding", "Unsupported encoding"))
}

#[lith::record]
pub struct Base64Decode {
    data: OwnedBytes,
    read: u32,
    error: u32,
}

const STANDARD: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const URL: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const fn inverse(alphabet: &[u8; 64]) -> [u8; 256] {
    let mut table = [255; 256];
    let mut i = 0;
    while i < 64 {
        table[alphabet[i] as usize] = i as u8;
        i += 1;
    }
    table
}

#[lith::methods]
impl Encoding {
    pub fn encode_base64(data: &[u8], url: bool, omit: bool) -> String {
        let table = if url { URL } else { STANDARD };
        let mut out = Vec::with_capacity(data.len().div_ceil(3) * 4);
        let encode = |a: u8, b: u8, c: u8| {
            [a >> 2, (a << 4 | b >> 4) & 63, (b << 2 | c >> 6) & 63, c & 63]
                .map(|v| table[v as usize])
        };
        let (groups, tail) = data.as_chunks::<3>();
        for &[a, b, c] in groups {
            out.extend_from_slice(&encode(a, b, c));
        }
        if !tail.is_empty() {
            let mut last = encode(tail[0], tail.get(1).copied().unwrap_or(0), 0);
            let end = tail.len() + 1;
            last[end..].fill(b'=');
            out.extend_from_slice(if omit { &last[..end] } else { &last });
        }
        String::from_utf8(out).expect("ASCII alphabet")
    }

    // ECMA-262 FromBase64. Return the committed prefix even on error (setFromBase64).
    #[lith(record)]
    pub fn decode_base64(text: String, url: bool, mode: u32, limit: u32) -> Base64Decode {
        const TABLES: [[u8; 256]; 2] = [inverse(STANDARD), inverse(URL)];
        let table = &TABLES[url as usize];
        let s = text.as_bytes();
        let limit = limit as usize;
        let mut out = Vec::with_capacity(limit.min(s.len() / 4 * 3 + 3));
        let mut read;
        let mut i = 0;
        let error = 'decode: loop {
            // stop immediately at capacity, even before whitespace.
            // Decode whole groups in one pass. On whitespace, padding or an invalid
            // byte, resume at the beginning of that group for exact error ordering.
            for g in s[i..].as_chunks::<4>().0.iter().take((limit - out.len()) / 3) {
                let [a, b, c, d] = g.map(|v| table[v as usize]);
                if a | b | c | d >= 64 { break; }
                out.extend_from_slice(&[a << 2 | b >> 4, b << 4 | c >> 2, c << 6 | d]);
                i += 4;
            }
            read = i;
            let remaining = limit - out.len();
            if remaining == 0 { break 0; }
            let mut bits = 0u32;
            for n in 0..4 {
                while i < s.len() && s[i].is_ascii_whitespace() { i += 1; }
                if i == s.len() || s[i] == b'=' {
                    if i == s.len() {
                        if n == 0 { read = i; break 'decode 0; }
                        if mode == 2 { break 'decode 0; }
                        if mode == 1 || n == 1 { break 'decode 2; }
                    } else {
                        let mut tail = s[i + 1..].iter().filter(|b| !b.is_ascii_whitespace());
                        if n < 2 { break 'decode 1; }
                        if n == 2 {
                            match tail.next() {
                                Some(b'=') => {}
                                None if mode == 2 => break 'decode 0,
                                _ => break 'decode 1,
                            }
                        }
                        if tail.next().is_some() { break 'decode 1; }
                        if mode == 1 && bits & (if n == 2 { 15 } else { 3 }) != 0 { break 'decode 3; }
                    }
                    out.extend_from_slice(&(bits << (32 - 6 * n)).to_be_bytes()[..n - 1]);
                    read = s.len();
                    break 'decode 0;
                }
                let v = table[s[i] as usize];
                if v == 255 { break 'decode 1; }
                if n > remaining { break 'decode 0; }
                bits = bits << 6 | u32::from(v);
                i += 1;
            }
            out.extend_from_slice(&bits.to_be_bytes()[1..]);
        };
        Base64Decode { data: crate::OwnedBytes::from_vec(out), read: read as u32, error }
    }
}

#[lith::methods]
impl Encoding {
    pub fn name_for_label(label: String) -> String {
        Charset::for_label(label.as_bytes()).map(|e| e.name().to_ascii_lowercase()).unwrap_or_default()
    }

    pub fn decoder(name: String, fatal: bool, ignore_bom: bool) -> Result<LegacyDecoder, SysError> {
        let encoding = charset(&name)?;
        let decoder = Mutex::new(Codec::new(new_decoder(encoding, ignore_bom)));
        Ok(LegacyDecoder { encoding, fatal, ignore_bom, decoder })
    }

    pub fn encoder(name: String) -> Result<TextCodec, SysError> {
        let charset = charset(&name)?;
        Ok(TextCodec { charset, state: Mutex::new(Codec::new(charset.new_encoder())) })
    }

    pub fn domain_to_ascii(domain: String) -> String {
        idna::domain_to_ascii_cow(domain.as_bytes(), idna::AsciiDenyList::URL)
            .map(|v| v.into_owned()).unwrap_or_default()
    }

    pub fn domain_to_unicode(domain: String) -> String {
        // Node converts label by label: a label IDNA rejects (e.g. a bare "xn--") keeps its
        // original ASCII, the rest of the host is still converted ("xn--bcher-kva.xn--" -> "bücher.xn--").
        domain.split('.').map(|label| {
            let (text, valid) = idna::domain_to_unicode(label);
            if valid.is_ok() { text } else { label.to_owned() }
        }).collect::<Vec<_>>().join(".")
    }
}

#[lith::methods]
impl TextCodec {
    pub fn encode(&self, text: String, stream: bool) -> Result<Vec<u8>, SysError> {
        // WHATWG output_encoding maps both UTF-16 labels to UTF-8. An explicit
        // charset request instead needs the original byte order, without a BOM.
        if self.charset == encoding_rs::UTF_16LE || self.charset == encoding_rs::UTF_16BE {
            let le = self.charset == encoding_rs::UTF_16LE;
            return Ok(text.encode_utf16().flat_map(|u| if le { u.to_le_bytes() } else { u.to_be_bytes() }).collect());
        }
        self.state.lock().run("encode", |encoder| {
            let mut input = text.as_str();
            let mut out = Vec::new();
            loop {
                out.reserve(encoder.max_buffer_length_from_utf8_if_no_unmappables(input.len())
                    .ok_or_else(|| SysError::new("EOVERFLOW", "encode", "Output too large"))?.max(32));
                let (result, read, _) = encoder.encode_from_utf8_to_vec(input, &mut out, !stream);
                input = &input[read..];
                if result == encoding_rs::CoderResult::InputEmpty { break; }
            }
            if !stream { *encoder = self.charset.new_encoder(); }
            Ok(out)
        })
    }
}

#[lith::methods]
impl LegacyDecoder {
    /// Decodes `input`; `stream` keeps a pending sequence for the next call, otherwise the decoder is reset after this one
    /// (a trailing incomplete sequence is then one U+FFFD). In fatal mode a malformed sequence is `None` (std throws the
    /// TypeError) and the decoder is reset, whatever `stream` said.
    pub fn decode(&self, data: &[u8], stream: bool) -> Result<Option<String>, SysError> {
        let mut input = data;
        self.decoder.lock().run("decode", |decoder| {
            let last = !stream;
            let mut out = String::new();
            let ok = loop {
                let need = if self.fatal { decoder.max_utf8_buffer_length_without_replacement(input.len()) } else { decoder.max_utf8_buffer_length(input.len()) };
                out.reserve(need.ok_or_else(|| SysError::new("EOVERFLOW", "decode", "TextDecoder output too large"))?);
                if self.fatal {
                    let (r, read) = decoder.decode_to_string_without_replacement(input, &mut out, last);
                    input = &input[read..];
                    match r {
                        DecoderResult::InputEmpty => break true,
                        DecoderResult::OutputFull => {}
                        DecoderResult::Malformed(..) => break false,
                    }
                } else {
                    let (r, read, _) = decoder.decode_to_string(input, &mut out, last);
                    input = &input[read..];
                    if r == encoding_rs::CoderResult::InputEmpty {
                        break true;
                    }
                }
            };
            if !ok || last {
                *decoder = new_decoder(self.encoding, self.ignore_bom);
            }
            Ok(ok.then_some(out))
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make(label: &str, fatal: bool, ignore_bom: bool) -> LegacyDecoder {
        let encoding = Charset::for_label(label.as_bytes()).unwrap();
        LegacyDecoder { encoding, fatal, ignore_bom, decoder: Mutex::new(Codec::new(new_decoder(encoding, ignore_bom))) }
    }
    fn text(d: &LegacyDecoder, bytes: &[u8], stream: bool) -> Option<String> {
        d.decode(bytes, stream).unwrap()
    }

    #[test]
    fn names_follow_the_standard() {
        assert_eq!(Encoding::name_for_label("GB2312".into()), "gbk");
        assert_eq!(Encoding::name_for_label(" latin1\n".into()), "windows-1252");
        assert_eq!(Encoding::name_for_label("ucs-2".into()), "utf-16le");
        assert_eq!(Encoding::name_for_label("sjis".into()), "shift_jis");
        assert_eq!(Encoding::name_for_label("hz-gb-2312".into()), "replacement");
        assert_eq!(Encoding::name_for_label("utf-7".into()), "");
    }
    #[test]
    fn bidirectional() {
        for (name, text, bytes) in [
            ("gb18030", "你好", &[0xc4, 0xe3, 0xba, 0xc3][..]),
            ("shift_jis", "こん", &[0x82, 0xb1, 0x82, 0xf1]),
            ("utf-16be", "你", &[0x4f, 0x60]),
        ] {
            let codec = Encoding::encoder(name.into()).unwrap();
            assert_eq!(codec.encode(text.into(), false).unwrap(), bytes);
            assert_eq!(make(name, true, false).decode(bytes, false).unwrap().unwrap(), text);
        }
        assert!(Encoding::encoder("replacement".into()).is_err());
        let encoder = Encoding::encoder("iso-2022-jp".into()).unwrap();
        let mut bytes = encoder.encode("日".into(), true).unwrap();
        bytes.extend(encoder.encode("本".into(), false).unwrap());
        assert_eq!(bytes, b"\x1b$BF|K\\\x1b(B");
        assert_eq!(encoder.encode("a".into(), false).unwrap(), b"a");
    }

    #[test]
    fn multibyte_and_streams() {
        let d = make("gbk", false, false);
        assert_eq!(text(&d, &[0xc4, 0xe3, 0xba, 0xc3], false).unwrap(), "你好");
        assert_eq!(text(&d, &[0xc4], true).unwrap(), "");
        assert_eq!(text(&d, &[0xe3], false).unwrap(), "你");
        assert_eq!(text(&d, &[0x41, 0xc4], false).unwrap(), "A\u{fffd}");
        let s = make("shift_jis", false, false);
        assert_eq!(text(&s, &[0x82, 0xb1, 0x82, 0xf1], false).unwrap(), "こん");
    }
    #[test]
    fn bom_handling() {
        let bytes = [0xff, 0xfe, 0x41, 0x00];
        assert_eq!(text(&make("utf-16le", false, false), &bytes, false).unwrap(), "A");
        assert_eq!(text(&make("utf-16le", false, true), &bytes, false).unwrap(), "\u{feff}A");
        // only the encoding's own BOM: a UTF-8 BOM is plain bytes for gbk
        assert_ne!(text(&make("gbk", false, false), &[0xef, 0xbb, 0xbf, 0x41], false).unwrap(), "A");
        // once per stream, again after the stream ends
        let d = make("utf-16le", false, false);
        assert_eq!(text(&d, &[0xff, 0xfe, 0x41], true).unwrap(), "");
        assert_eq!(text(&d, &[0x00, 0xff, 0xfe], false).unwrap(), "A\u{feff}");
        assert_eq!(text(&d, &bytes, false).unwrap(), "A");
    }
    #[test]
    fn fatal_errors_reset_the_decoder() {
        let d = make("gbk", true, false);
        assert!(text(&d, &[0x81, 0x20], false).is_none());
        assert_eq!(text(&d, &[0xc4, 0xe3], false).unwrap(), "你");
        assert!(text(&d, &[0xc4], false).is_none());
        text(&d, &[0xc4], true).unwrap();
        assert!(text(&d, &[0x20], true).is_none());
        assert_eq!(text(&d, &[0xc4, 0xe3], false).unwrap(), "你");
        assert!(text(&make("utf-16be", true, false), &[0xdc, 0x00, 0x00, 0x41], false).is_none());
        assert_eq!(text(&make("windows-1252", true, false), &[0x41, 0x81, 0x42], false).unwrap(), "A\u{81}B");
    }
    #[test]
    fn large_inputs_grow_the_output() {
        let d = make("windows-1252", false, false);
        let input = vec![0x80u8; 100_000];
        assert_eq!(text(&d, &input, false).unwrap().chars().count(), 100_000);
    }
}

#[test]
fn codec_unwind_is_reported_as_io_error() {
    let mut state = Codec::new(());
    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        state.run::<()>("decode", |_| panic!("interrupted"))
    }));
    assert!(result.is_err());
    assert_eq!(state.run("decode", |_| Ok(())).unwrap_err().code, "EIO");
}
