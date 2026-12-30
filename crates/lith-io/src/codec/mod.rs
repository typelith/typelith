//! Incremental compression. A caller owns the unconsumed suffix and provides
//! the next output window only after its downstream write has settled.
#![forbid(unsafe_code)]
use crate::compress::{Error, Result};
use flate2::{bufread, Compression, Decompress, FlushDecompress, Status};
use std::io::{self, BufRead, Read};

pub const WINDOW: usize = 64 * 1024;

#[derive(Debug, PartialEq, Eq)]
#[repr(u32)]
pub enum CodecState { NeedInput, NeedOutput, Finished }
#[derive(Debug)]
pub struct CodecProgress {
    pub consumed: usize,
    pub produced: usize,
    pub state: CodecState,
}
pub trait ByteCodec: Send + 'static {
    fn step(&mut self, input: &[u8], output: &mut [u8], eof: bool) -> Result<CodecProgress>;
}

fn invalid(message: impl ToString) -> Error { Error { code: "Z_DATA_ERROR", message: message.to_string() } }

// flate2 owns its BufRead. Present at most one fixed window, report the exact
// consumed prefix and discard the remainder. WouldBlock distinguishes a split
// gzip header/trailer from a truncated final input.
#[derive(Default)]
struct Feed {
    bytes: Vec<u8>,
    pos: usize,
    eof: bool,
}
impl BufRead for Feed {
    fn fill_buf(&mut self) -> io::Result<&[u8]> {
        if self.pos == self.bytes.len() && !self.eof {
            return Err(io::ErrorKind::WouldBlock.into());
        }
        Ok(&self.bytes[self.pos..])
    }
    fn consume(&mut self, n: usize) { self.pos += n; }
}
impl Read for Feed {
    fn read(&mut self, mut target: &mut [u8]) -> io::Result<usize> {
        let n = io::Write::write(&mut target, self.fill_buf()?)?;
        self.consume(n);
        Ok(n)
    }
}

trait Filter: Read + Send { fn feed(&mut self) -> &mut Feed; }
macro_rules! filter {
    ($codec:ident) => {
        impl Filter for bufread::$codec<Feed> {
            fn feed(&mut self) -> &mut Feed { self.get_mut() }
        }
    };
}
filter!(GzEncoder);
filter!(GzDecoder);
filter!(ZlibEncoder);
filter!(DeflateEncoder);

impl Filter for zstd::stream::read::Encoder<'static, Feed> {
    fn feed(&mut self) -> &mut Feed { self.get_mut() }
}
impl Filter for zstd::stream::read::Decoder<'static, Feed> {
    fn feed(&mut self) -> &mut Feed { self.get_mut() }
}

use brotli::enc::{encode::{BrotliEncoderOperation, BrotliEncoderStateStruct}, StandardAlloc};
// Each constructor captures only its own engine. Neither stepping nor dropping
// a flate stream should require the Brotli or Zstd implementation.
type Step = dyn FnMut(&[u8], &mut [u8], bool) -> Result<(usize, usize, CodecState)> + Send;
pub struct CompressionState(Option<Box<Step>>);

impl CompressionState {
    fn filter(mut filter: impl Filter + 'static) -> Self {
        use CodecState::*;
        Self(Some(Box::new(move |input, output, eof| {
            let feed = filter.feed();
            feed.bytes.clear();
            feed.bytes.extend_from_slice(&input[..input.len().min(WINDOW)]);
            feed.pos = 0;
            feed.eof = eof && input.len() <= WINDOW;
            let result = filter.read(output);
            let consumed = filter.feed().pos;
            Ok(match result {
                Ok(0) => (consumed, 0, Finished),
                Ok(n) => (consumed, n, NeedOutput),
                Err(e) if e.kind() == io::ErrorKind::WouldBlock => {
                    (consumed, 0, if consumed < input.len() { NeedOutput } else { NeedInput })
                }
                Err(e) => return Err(invalid(e)),
            })
        })))
    }

    pub fn zstd() -> Result<Self> {
        Ok(Self::filter(zstd::stream::read::Encoder::with_buffer(Feed::default(), 3).map_err(invalid)?))
    }

    pub fn unzstd() -> Result<Self> {
        Ok(Self::filter(zstd::stream::read::Decoder::with_buffer(Feed::default()).map_err(invalid)?))
    }

    pub fn gzip() -> Self {
        Self::filter(bufread::GzEncoder::new(Feed::default(), Compression::default()))
    }

    /// One gzip member, as Compression Streams asks: another one behind it is trailing data.
    pub fn gunzip() -> Self {
        Self::filter(bufread::GzDecoder::new(Feed::default()))
    }

    pub fn deflate() -> Self {
        Self::filter(bufread::ZlibEncoder::new(Feed::default(), Compression::default()))
    }

    pub fn deflate_raw() -> Self {
        Self::filter(bufread::DeflateEncoder::new(Feed::default(), Compression::default()))
    }

    // StreamEnd distinguishes truncated raw/zlib input from a complete stream.
    pub fn inflate(zlib: bool) -> Self {
        use CodecState::*;
        let mut d = Decompress::new(zlib);
        Self(Some(Box::new(move |input, output, eof| {
            let (i, o) = (d.total_in(), d.total_out());
            let status = d.decompress(input, output, FlushDecompress::None).map_err(invalid)?;
            let (used, n) = ((d.total_in() - i) as usize, (d.total_out() - o) as usize);
            let state = if status == Status::StreamEnd {
                Finished
            } else if used < input.len() || n == output.len() || eof {
                NeedOutput
            } else {
                NeedInput
            };
            Ok((used, n, state))
        })))
    }

    pub fn unbrotli() -> Self {
        use CodecState::*;
        let mut decoder = Box::new(brotli::BrotliState::new(
            StandardAlloc::default(), StandardAlloc::default(), StandardAlloc::default(),
        ));
        Self(Some(Box::new(move |input, output, eof| {
            use brotli::BrotliResult::*;
            let (mut used, mut n) = (0, 0);
            let state = match brotli::BrotliDecompressStream(
                &mut input.len(), &mut used, input, &mut output.len(), &mut n, output, &mut 0, &mut *decoder,
            ) {
                ResultSuccess => Finished,
                NeedsMoreOutput => NeedOutput,
                NeedsMoreInput if !eof => NeedInput,
                _ => return Err(invalid("invalid or truncated brotli stream")),
            };
            Ok((used, n, state))
        })))
    }

    pub fn brotli() -> Self {
        use CodecState::*;
        let mut encoder = Box::new(BrotliEncoderStateStruct::new(StandardAlloc::default()));
        encoder.params.quality = 5;
        Self(Some(Box::new(move |input, output, eof| {
            use BrotliEncoderOperation::*;
            let op = if eof { BROTLI_OPERATION_FINISH } else { BROTLI_OPERATION_PROCESS };
            let (mut used, mut n) = (0, 0);
            if !encoder.compress_stream(op, &mut input.len(), input, &mut used,
                &mut output.len(), output, &mut n, &mut None, &mut |_, _, _, _| {}) {
                return Err(invalid("brotli encoding failed"));
            }
            let state = if encoder.is_finished() { Finished }
                else if eof || encoder.has_more_output() || used < input.len() { NeedOutput }
                else { NeedInput };
            Ok((used, n, state))
        })))
    }
}
impl ByteCodec for CompressionState {
    fn step(&mut self, input: &[u8], output: &mut [u8], eof: bool) -> Result<CodecProgress> {
        use CodecState::*;
        if output.is_empty() { return Err(invalid("empty codec output window")); }
        let limit = output.len().min(WINDOW);
        let output = &mut output[..limit];
        let (consumed, produced, mut state) = match &mut self.0 {
            Some(step) => step(input, output, eof)?,
            None => (0, 0, Finished),
        };
        if state == NeedOutput && consumed == 0 && produced == 0 {
            return Err(invalid("truncated or stalled codec stream"));
        }
        if state == Finished {
            self.0 = None;
            if consumed != input.len() {
                if produced == 0 { return Err(invalid("trailing compressed bytes")); }
                state = NeedOutput; // the output comes first; the next step finds what is left over
            }
        }
        Ok(CodecProgress { consumed, produced, state })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(format: &str, input: &[u8], chunk: usize, window: usize) -> Result<Vec<u8>> {
        let mut codec = match format {
            "gzip" => CompressionState::gzip(),
            "gunzip" => CompressionState::gunzip(),
            "deflate" => CompressionState::deflate(),
            "deflateRaw" => CompressionState::deflate_raw(),
            "inflate" | "inflateRaw" => CompressionState::inflate(format == "inflate"),
            "brotli" => CompressionState::brotli(),
            "unbrotli" => CompressionState::unbrotli(),
            "zstd" => CompressionState::zstd()?,
            "unzstd" => CompressionState::unzstd()?,
            _ => panic!("unknown test codec {format}"),
        };
        let mut pos = 0;
        let mut end = input.len().min(chunk);
        let mut all = Vec::new();
        let mut buf = vec![0xa5; window + 1];
        loop {
            let p = codec.step(&input[pos..end], &mut buf[..window], end == input.len())?;
            assert!(p.consumed <= end - pos && p.produced <= window);
            assert_eq!(buf[window], 0xa5);
            all.extend_from_slice(&buf[..p.produced]);
            pos += p.consumed;
            match p.state {
                CodecState::Finished => { assert_eq!(pos, input.len()); return Ok(all); }
                CodecState::NeedInput => {
                    assert_eq!(pos, end);
                    assert!(end < input.len());
                    end = (end + chunk).min(input.len());
                }
                CodecState::NeedOutput => assert!(p.produced + p.consumed > 0),
            }
        }
    }

    #[test]
    fn fragmented_headers_trailers_and_truncation() {
        for (enc, dec) in [("gzip", "gunzip"), ("deflate", "inflate"), ("deflateRaw", "inflateRaw"), ("brotli", "unbrotli"), ("zstd", "unzstd")] {
            let data = b"streaming with single-byte windows";
            let compressed = run(enc, data, 1, 1).unwrap();
            assert_eq!(run(dec, &compressed, 1, 1).unwrap(), data);
            assert!(run(dec, &compressed[..compressed.len()-1], 1, 1).is_err());
        }
    }

    #[test]
    fn extended_formats_drain_exact_windows() {
        let data: Vec<u8> = (0..WINDOW * 3 + 7).map(|i| (i.wrapping_mul(101) >> 3) as u8).collect();
        for (enc, dec) in [("brotli", "unbrotli"), ("zstd", "unzstd")] {
            let compressed = run(enc, &data, WINDOW, 17).unwrap();
            assert_eq!(run(dec, &compressed, 7, 257).unwrap(), data);
            assert!(run(dec, &compressed[..compressed.len()-1], 7, 257).is_err());
            assert!(run(dec, &[0xff; 32], 1, 1).is_err());
            assert!(run(dec, &run(enc, &[], 1, 1).unwrap(), 1, 1).unwrap().is_empty());
        }
    }

    #[test]
    fn bomb_never_exceeds_the_granted_window() {
        let data = vec![42; 4 * 1024 * 1024];
        let compressed = crate::compress::gzip(&data, 9);
        assert!(compressed.len() < 8192);
        let mut decoder = CompressionState::gunzip();
        assert!(decoder.step(&compressed, &mut [], true).is_err());
        assert_eq!(run("gunzip", &compressed, compressed.len(), 257).unwrap(), data);
    }

    /// The end of the data and what follows it can come in one input: the output is delivered, then the error.
    #[test]
    fn trailing_bytes_fail_after_the_output() {
        let two = [crate::compress::gzip(b"hello", 1), crate::compress::gzip(b"world", 9)].concat();
        let mut inputs = vec![("gunzip", two)];
        for (enc, dec) in [("gzip", "gunzip"), ("deflate", "inflate"), ("deflateRaw", "inflateRaw"), ("brotli", "unbrotli"), ("zstd", "unzstd")] {
            let mut bytes = run(enc, b"hello", WINDOW, WINDOW).unwrap();
            bytes.push(0);
            inputs.push((dec, bytes));
        }
        for ((format, input), chunk) in inputs.iter().flat_map(|input| [(input, 1), (input, WINDOW)]) {
            let mut codec = match *format {
                "gunzip" => CompressionState::gunzip(),
                "unbrotli" => CompressionState::unbrotli(),
                "unzstd" => CompressionState::unzstd().unwrap(),
                _ => CompressionState::inflate(*format == "inflate"),
            };
            let (mut pos, mut all, mut out) = (0, Vec::new(), [0; 64]);
            while pos < input.len() {
                let end = input.len().min(pos + chunk);
                match codec.step(&input[pos..end], &mut out, end == input.len()) {
                    Ok(p) => {
                        all.extend_from_slice(&out[..p.produced]);
                        pos += p.consumed;
                    }
                    Err(_) => break,
                }
            }
            assert!(pos < input.len(), "{format}: accepted what follows the data ({chunk})");
            assert_eq!(all, b"hello", "{format} ({chunk})");
        }
        assert!(run("gunzip", &[], 1, 1).is_err());
    }
}
