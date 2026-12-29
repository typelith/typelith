//! Console writes: `std::io::stdout()` / `stderr()` (flushed after each write, the runtime's own buffering is in output.rs; shares std's handle and lock with `print!` of Rust code in the same `.a`,
//! so output does not interleave). std treats a closed standard output (EBADF) as a silent success.
use std::io::Write;

/// Console writes; any OS error is closed (a broken pipe ends a standalone program).
pub fn write_console(stream: u32, bytes: &[u8]) -> lith_abi::Status {
    let written = match stream {
        1 => {
            let mut out = std::io::stdout().lock();
            write_waiting(&mut out, 1, bytes)
        }
        2 => write_waiting(&mut std::io::stderr().lock(), 2, bytes),
        _ => return lith_abi::STATUS_INVALID_ARGUMENT,
    };
    match written {
        Ok(()) => lith_abi::STATUS_OK,
        Err(_error) => {
            #[cfg(unix)]
            if _error.kind() == std::io::ErrorKind::BrokenPipe {
                lith_core::platform::console_reader_gone();
            }
            lith_abi::STATUS_CLOSED
        }
    }
}

/// `write_all` and `flush` that wait out a full non-blocking descriptor, which a parent may hand down, instead of
/// dropping what is left.
fn write_waiting(out: &mut impl Write, fd: i32, mut bytes: &[u8]) -> std::io::Result<()> {
    while !bytes.is_empty() {
        match out.write(bytes) {
            Ok(0) => return Err(std::io::ErrorKind::WriteZero.into()),
            Ok(written) => bytes = &bytes[written..],
            Err(error) => wait_out(error, fd)?,
        }
    }
    while let Err(error) = out.flush() {
        wait_out(error, fd)?;
    }
    Ok(())
}
/// Returns when the write is worth another try.
fn wait_out(error: std::io::Error, _fd: i32) -> std::io::Result<()> {
    match error.kind() {
        std::io::ErrorKind::Interrupted => Ok(()),
        #[cfg(unix)]
        std::io::ErrorKind::WouldBlock => {
            lith_core::platform::wait_writable(_fd);
            Ok(())
        }
        _ => Err(error),
    }
}
