//! PNG encoding: RGBA8, filter 0 on each row, zlib with stored (uncompressed) blocks. The frame buffer is premultiplied:
//! pixels with alpha ≠ 255 are unpremultiplied before writing.

// CRC-32 (IEEE 802.3): crc32fast. Adler-32 is computed while writing, in the loop below.
use crc32fast::hash as crc;

/// w × h premultiplied RGBA8 (little-endian r | g << 8 | b << 16 | a << 24) → PNG file bytes.
pub fn encode(pixels: &[u32], w: u32, h: u32) -> Vec<u8> {
    let raw = h as u64 * (w as u64 * 4 + 1);
    let mut out = Vec::with_capacity(raw as usize + 128);
    out.extend_from_slice(&[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    let mut ihdr = Vec::with_capacity(17);
    ihdr.extend_from_slice(b"IHDR");
    ihdr.extend_from_slice(&w.to_be_bytes());
    ihdr.extend_from_slice(&h.to_be_bytes());
    ihdr.extend_from_slice(&[8, 6, 0, 0, 0]);
    out.extend_from_slice(&13u32.to_be_bytes());
    out.extend_from_slice(&ihdr);
    out.extend_from_slice(&crc(&ihdr).to_be_bytes());
    let blocks = raw.div_ceil(65535);
    let idat = 2 + raw + blocks * 5 + 4;
    let mut chunk = Vec::with_capacity(idat as usize + 4);
    chunk.extend_from_slice(b"IDAT");
    chunk.extend_from_slice(&[0x78, 0x01]);
    let (mut s1, mut s2): (u32, u32) = (1, 0);
    let mut left = raw;
    let mut in_block: u64 = 0;
    for y in 0..h {
        for i in 0..(w * 4 + 1) {
            if in_block == 0 {
                let n = if left < 65535 { left } else { 65535 };
                chunk.push(if left <= 65535 { 1 } else { 0 });
                chunk.push((n & 255) as u8);
                chunk.push((n >> 8) as u8);
                chunk.push((!n & 255) as u8);
                chunk.push(((!n >> 8) & 255) as u8);
                in_block = n;
            }
            let mut v: u32 = 0;
            if i > 0 {
                let k = i - 1;
                let px = pixels[(y * w + k / 4) as usize];
                let a = px >> 24;
                let c = k & 3;
                v = (px >> (c * 8)) & 255;
                if c < 3 && a != 255 {
                    v = (v * 255 + a / 2).checked_div(a).map_or(0, |q| q.min(255));
                }
            }
            chunk.push(v as u8);
            s1 = (s1 + v) % 65521;
            s2 = (s2 + s1) % 65521;
            in_block -= 1;
            left -= 1;
        }
    }
    chunk.extend_from_slice(&((s2 << 16) | s1).to_be_bytes());
    out.extend_from_slice(&(idat as u32).to_be_bytes());
    out.extend_from_slice(&chunk);
    out.extend_from_slice(&crc(&chunk).to_be_bytes());
    out.extend_from_slice(&0u32.to_be_bytes());
    out.extend_from_slice(b"IEND");
    out.extend_from_slice(&0xae426082u32.to_be_bytes());
    out
}
