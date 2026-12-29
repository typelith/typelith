//! What the Unix `std::os::unix::fs` extension traits give `fs.rs`, on Windows: positioned I/O is `seek_read` / `seek_write` with the
//! file pointer they move put back (another operation on the handle must wait: `OpenFile`), and a chmod is the read-only attribute (no write bit).
#![forbid(unsafe_code)]
use std::fs::{File, Permissions};
use std::io::{self, Seek, SeekFrom};
use std::os::windows::fs::FileExt as WinFileExt;

pub trait FileExt {
    fn read_at(&self, buf: &mut [u8], offset: u64) -> io::Result<usize>;
    fn write_at(&self, buf: &[u8], offset: u64) -> io::Result<usize>;
}
/// `run`, leaving the file pointer where it was, also when `run` fails.
fn keeping_pointer(mut file: &File, run: impl FnOnce(&File) -> io::Result<usize>) -> io::Result<usize> {
    let at = file.stream_position()?;
    let done = run(file);
    let kept = file.seek(SeekFrom::Start(at));
    let count = done?;
    kept?;
    Ok(count)
}
impl FileExt for File {
    fn read_at(&self, buf: &mut [u8], offset: u64) -> io::Result<usize> { keeping_pointer(self, |file| file.seek_read(buf, offset)) }
    fn write_at(&self, buf: &[u8], offset: u64) -> io::Result<usize> { keeping_pointer(self, |file| file.seek_write(buf, offset)) }
}

/// The permissions `path` has, with the read-only attribute set from `mode`: std has no public constructor, and every other
/// attribute must stay.
pub fn permissions(path: &std::path::Path, mode: u32) -> io::Result<Permissions> {
    let mut p = std::fs::metadata(path)?.permissions();
    // as libuv: the owner's write bit decides
    p.set_readonly(mode & 0o200 == 0);
    Ok(p)
}
