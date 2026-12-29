//! Read-only program assets shared by fetch and Lapis. The linker resolves
//! the table once, before any isolate or image worker can run.
use std::{borrow::Cow, io, str};

extern "C" {
    static __lith_assets_table: [u64; 2];
}

fn table() -> &'static [u8] {
    // SAFETY: driver/project/assets.ts emits a contiguous immutable section, with
    // its exact byte length in word zero. empty.c follows the same contract.
    unsafe {
        let start = std::ptr::addr_of!(__lith_assets_table).cast::<u8>();
        std::slice::from_raw_parts(start, __lith_assets_table[0] as usize)
    }
}

pub fn is_dev() -> bool {
    table()[8] != 0
}

pub fn read(uri: &str, scale: f32, dark: bool) -> io::Result<Cow<'static, [u8]>> {
    read_with_density(uri, scale, dark, u64::MAX).map(|(data, _)| data)
}

/// Read at most `limit` bytes from disk, even if the file grows while
/// decoding. Embedded payloads are already borrowed and never copied.
pub fn read_with_density(uri: &str, scale: f32, dark: bool, limit: u64) -> io::Result<(Cow<'static, [u8]>, f32)> {
    let (data, density) = lookup(table(), uri, scale, dark)?;
    let bytes = if is_dev() {
        let path = str::from_utf8(data).map_err(io::Error::other)?;
        use std::io::Read;
        let mut bytes = Vec::new();
        std::fs::File::open(path)?.take(limit).read_to_end(&mut bytes)?;
        Cow::Owned(bytes)
    } else {
        Cow::Borrowed(data)
    };
    Ok((bytes, density))
}

// Only queried by a dev session on initial use and on the driver's hot
// notification. The compositor and release builds perform no file I/O.
pub fn revision(uri: &str) -> u64 {
    use std::hash::{Hash, Hasher};
    if !is_dev() { return 0; }
    let data = table();
    let mut hash = std::collections::hash_map::DefaultHasher::new();
    for row in variants(data, uri) {
        let path = str::from_utf8(payload(data, row)).unwrap();
        let meta = std::fs::metadata(path).ok();
        meta.as_ref().map(|m| m.len()).hash(&mut hash);
        meta.and_then(|m| m.modified().ok()).hash(&mut hash);
    }
    hash.finish()
}

fn word(row: &[u8], i: usize) -> usize {
    u64::from_le_bytes(row[i..i + 8].try_into().unwrap()) as usize
}

fn payload<'a>(data: &'a [u8], row: &[u8]) -> &'a [u8] {
    let offset = word(row, 64);
    &data[offset..offset + word(row, 72)]
}

fn variants<'a>(data: &'a [u8], uri: &str) -> &'a [[u8; 96]] {
    let id = uri.strip_prefix("asset://").unwrap_or("").as_bytes();
    // Header: total size, dev flag, reserved, row count. Sorted 96-byte
    // rows: SHA256 hex, offset, length, density, dark. All integers LE.
    let count = u32::from_le_bytes(data[12..16].try_into().unwrap()) as usize;
    let rows = data[16..16 + count * 96].as_chunks::<96>().0;
    let start = rows.partition_point(|r| &r[..64] < id);
    let end = start + rows[start..].partition_point(|r| &r[..64] == id);
    &rows[start..end]
}

fn lookup<'a>(data: &'a [u8], uri: &str, scale: f32, dark: bool) -> io::Result<(&'a [u8], f32)> {
    let missing = || io::Error::new(io::ErrorKind::NotFound, "unknown asset URI");
    let desired = scale.ceil().clamp(1.0, 3.0) as usize;
    let row = variants(data, uri).iter().min_by_key(|r| {
        let d = word(*r, 80);
        (word(*r, 88) != dark as usize, d < desired, d.abs_diff(desired))
    }).ok_or_else(missing)?;
    Ok((payload(data, row), word(row, 80) as f32))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn selection_prefers_theme_then_sufficient_density() {
        let mut buf = vec![0u8; 16 + 96 * 4];
        buf[12] = 4;
        for (i, row) in buf[16..].as_chunks_mut::<96>().0.iter_mut().enumerate() {
            row[..64].fill(b'a');
            row[80] = [1, 2, 3, 2][i];
            row[88] = u8::from(i == 3);
            row[64..72].copy_from_slice(&(16 + 96 * i as u64 + 88).to_le_bytes());
            row[72] = 1;
        }
        let uri = format!("asset://{}", "a".repeat(64));
        assert_eq!(lookup(&buf, &uri, 1.25, false).unwrap(), (&[0][..], 2.0));
        assert_eq!(lookup(&buf, &uri, 4.0, false).unwrap(), (&[0][..], 3.0));
        assert_eq!(lookup(&buf, &uri, 3.0, true).unwrap(), (&[1][..], 2.0));
        assert!(lookup(&buf, "blob:bad", 1.0, false).is_err());
        assert!(read(&uri, 1.0, false).is_err());
    }
}
