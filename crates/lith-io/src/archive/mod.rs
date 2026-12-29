#![forbid(unsafe_code)]
pub(crate) mod zip;
#[cfg(feature = "compress")]
mod tar;
#[cfg(feature = "compress")]
pub use tar::{pack, unpack};

use crate::vfs::{path, VfsError, ZipProvider};
use std::io::{Error, ErrorKind, Result};

pub struct Zip(ZipProvider);
impl Zip {
    pub fn open(data: Vec<u8>) -> Result<Self> {
        let invalid = |e: VfsError| Error::new(ErrorKind::InvalidData, e.to_string());
        Ok(Self(ZipProvider::from_buffer(data).map_err(invalid)?))
    }
    pub fn read(&self, name: &str) -> Result<Vec<u8>> {
        use crate::errno::posix::{EACCES, EINVAL};
        let failed = |e: VfsError| Error::other(e.at("open", name));
        if name.contains('\0') {
            return Err(failed(VfsError::new("EINVAL", EINVAL)));
        }
        let rel = path::entry(name).ok_or_else(|| failed(VfsError::new("EACCES", EACCES)))?;
        self.0.read(&rel).map(crate::vfs::Bytes::into_vec).map_err(failed)
    }
    pub fn names(&self) -> Result<Vec<String>> {
        Ok(self.0.file_names())
    }
}

#[derive(Default)]
pub struct ZipWriter {
    entries: Vec<zip::ZipEntry>,
    size: u64,
}
impl ZipWriter {
    pub fn add(&mut self, name: &str, data: &[u8]) -> Result<()> {
        // Classic ZIP only. Include both headers and the central directory in the bound.
        let size = self.size + 76 + 2 * name.len() as u64 + data.len() as u64;
        if name.len() > u16::MAX as usize || self.entries.len() >= 65534 || size + 22 >= u32::MAX as u64 {
            return Err(Error::new(ErrorKind::InvalidInput, "ZIP64 required"));
        }
        if name.contains(['\\', '\0', ':']) || name.split('/').any(|p| matches!(p, "" | "." | "..")) {
            return Err(Error::new(ErrorKind::InvalidInput, "invalid ZIP path"));
        }
        self.entries.push(zip::stored(name, data));
        self.size = size;
        Ok(())
    }
    pub fn finish(&self) -> Result<Vec<u8>> {
        let bytes = zip::build_zip(&self.entries, &[]);
        // Apply the same directory-conflict and duplicate-name rules as readers.
        ZipProvider::from_buffer(bytes.clone()).map_err(Error::other)?;
        Ok(bytes)
    }
}

#[cfg(all(feature = "rt", feature = "compress"))]
pub use tar::{pack_filtered_stream, pack_stream, unpack_stream};

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn zip_random_access() {
        let mut w = ZipWriter::default();
        assert!(w.add("../escape", b"x").is_err());
        w.add("dir/file", b"abc").unwrap();
        w.add("other", b"def").unwrap();
        let zip = Zip::open(w.finish().unwrap()).unwrap();
        assert_eq!(zip.names().unwrap(), ["dir/file", "other"]);
        assert_eq!(zip.read("other").unwrap(), b"def");
        assert_eq!(zip.read("dir/file").unwrap(), b"abc");
        w.add("other", b"duplicate").unwrap();
        assert!(w.finish().is_err());
    }
}
