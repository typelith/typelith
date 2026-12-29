#![forbid(unsafe_code)]
use crate::SysError;
use lith_io::{archive, Reader, Writer};

fn failed(err: std::io::Error) -> SysError {
    use std::io::ErrorKind;
    let code = if let Some(e) = err.get_ref().and_then(|e| e.downcast_ref::<lith_io::vfs::VfsError>()) {
        e.code
    } else if let Some(errno) = err.raw_os_error() {
        lith_io::errno_name(errno)
    } else {
        match err.kind() {
            ErrorKind::InvalidInput | ErrorKind::InvalidData => "EINVAL",
            ErrorKind::NotFound => "ENOENT",
            ErrorKind::PermissionDenied => "EACCES",
            _ => "EIO",
        }
    };
    SysError::new(code, "archive", err.to_string())
}

#[lith::class]
#[repr(C)]
pub struct Archive {}
#[lith::class]
#[repr(C)]
pub struct ZipReader { files: archive::Zip }
#[lith::class]
#[repr(C)]
pub struct ZipWriter { files: archive::ZipWriter }
#[lith::class]
#[repr(C)]
pub struct TarFilter { reply: Option<std::sync::mpsc::Sender<bool>> }
lith_core::native_by_value!(ZipReader, ZipWriter, TarFilter);

#[lith::methods]
impl Archive {
    pub fn open_zip(bytes: Vec<u8>) -> Result<ZipReader, SysError> {
        Ok(ZipReader { files: archive::Zip::open(bytes).map_err(failed)? })
    }
    pub fn create_zip() -> ZipWriter { ZipWriter { files: archive::ZipWriter::default() } }
    pub fn pack_tar(path: String, gzip: bool) -> Reader {
        archive::pack_stream(path, gzip)
    }
    pub fn create_tar_filter() -> TarFilter { TarFilter { reply: None } }
    pub fn unpack_tar(path: String, gzip: bool) -> Writer {
        archive::unpack_stream(path, gzip)
    }
}
#[lith::methods]
impl TarFilter {
    pub fn pack(&mut self, path: String, gzip: bool, entries: crate::Port<String>) -> Reader {
        let (reader, reply) = archive::pack_filtered_stream(path, gzip, entries);
        self.reply = Some(reply);
        reader
    }
    pub fn decide(&self, include: bool) {
        if let Some(reply) = &self.reply {
            let _ = reply.send(include);
        }
    }
    pub fn close(&mut self) { self.reply = None; }
}
#[lith::methods]
impl ZipReader {
    pub fn names(&self) -> Result<Vec<String>, SysError> { self.files.names().map_err(failed) }
    pub fn read(&self, name: String) -> Result<Vec<u8>, SysError> { self.files.read(&name).map_err(failed) }
}
#[lith::methods]
impl ZipWriter {
    pub fn add(&mut self, name: String, data: &[u8]) -> Result<(), SysError> {
        self.files.add(&name, data).map_err(failed)
    }
    pub fn finish(&self) -> Result<Vec<u8>, SysError> { self.files.finish().map_err(failed) }
}

#[test]
fn regression_archive_codes() {
    let mut writer = Archive::create_zip();
    assert_eq!(writer.add("../bad".into(), &[]).unwrap_err().code, "EINVAL");
    writer.add("ok".into(), &[]).unwrap();
    let zip = Archive::open_zip(writer.finish().unwrap()).unwrap();
    assert_eq!(zip.read("missing".into()).unwrap_err().code, "ENOENT");
}
