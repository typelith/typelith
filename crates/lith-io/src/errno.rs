//! OS error number → POSIX error name → libuv description text. The structured errors of `fs` and `http-client` both use it,
//! so it sits in one module shared by the two.

/// POSIX error name (libuv's uv_err_name). `errno` is the value of `std::io::Error::raw_os_error`: errno on Unix, the
/// Win32 / WinSock error code on Windows (translated to a POSIX name like libuv's uv_translate_sys_error). `E_UNKNOWN` when there is no name.
#[cfg(unix)]
pub fn errno_name(errno: i32) -> &'static str {
    macro_rules! table {
        ($($e:ident),*) => {
            $(if errno == nix::errno::Errno::$e as i32 { return stringify!($e); })*
        };
    }
    table!(
        E2BIG, EACCES, EADDRINUSE, EADDRNOTAVAIL, EAFNOSUPPORT, EAGAIN, EALREADY, EBADF, EBUSY, ECANCELED, ECONNABORTED,
        ECONNREFUSED, ECONNRESET, EDESTADDRREQ, EEXIST, EFAULT, EFBIG, EHOSTUNREACH, EINTR, EINVAL, EIO, EISCONN, EISDIR,
        ELOOP, EMFILE, EMSGSIZE, ENAMETOOLONG, ENETDOWN, ENETUNREACH, ENFILE, ENOBUFS, ENODEV, ENOENT, ENOMEM,
        ENOPROTOOPT, ENOSPC, ENOSYS, ENOTCONN, ENOTDIR, ENOTEMPTY, ENOTSOCK, ENOTSUP, EOVERFLOW, EPERM, EPIPE, EPROTO,
        EPROTONOSUPPORT, EPROTOTYPE, ERANGE, EROFS, ESPIPE, ESRCH, ETIMEDOUT, ETXTBSY, EXDEV, ENXIO, EMLINK, ENOTTY,
        EILSEQ, ENODATA, ENOEXEC
    );
    "E_UNKNOWN"
}

/// Windows: Win32 and WinSock error code → POSIX name, following libuv (uv_translate_sys_error in src/win/error.c). The codes are the values of the same-named constants of windows-sys
/// (lith-io does not depend on windows-sys: FFI is allowed only in lith-core / lapis-host, see the unsafe-boundary gate); the comments give the constant names
#[cfg(windows)]
pub fn errno_name(errno: i32) -> &'static str {
    match errno {
        2 | 3 | 15 | 123 | 161 | 126 | 203 => "ENOENT", // ERROR_FILE_NOT_FOUND, ERROR_PATH_NOT_FOUND, ERROR_INVALID_DRIVE, ERROR_INVALID_NAME, ERROR_BAD_PATHNAME, ERROR_MOD_NOT_FOUND, ERROR_ENVVAR_NOT_FOUND
        5 | 1314 => "EPERM", // ERROR_ACCESS_DENIED, ERROR_PRIVILEGE_NOT_HELD
        998 | 740 | 1920 => "EACCES", // ERROR_NOACCESS, ERROR_ELEVATION_REQUIRED, ERROR_CANT_ACCESS_FILE
        6 | 1004 => "EBADF", // ERROR_INVALID_HANDLE, ERROR_INVALID_FLAGS
        4 => "EMFILE", // ERROR_TOO_MANY_OPEN_FILES
        8 | 14 => "ENOMEM", // ERROR_NOT_ENOUGH_MEMORY, ERROR_OUTOFMEMORY
        17 => "EXDEV", // ERROR_NOT_SAME_DEVICE
        19 => "EROFS", // ERROR_WRITE_PROTECT
        32 | 33 | 170 | 231 => "EBUSY", // ERROR_SHARING_VIOLATION, ERROR_LOCK_VIOLATION, ERROR_BUSY, ERROR_PIPE_BUSY
        50 => "ENOTSUP", // ERROR_NOT_SUPPORTED
        64 => "ECONNRESET", // ERROR_NETNAME_DELETED
        80 | 183 => "EEXIST", // ERROR_FILE_EXISTS, ERROR_ALREADY_EXISTS
        87 | 131 | 1464 => "EINVAL", // ERROR_INVALID_PARAMETER, ERROR_NEGATIVE_SEEK, ERROR_SYMLINK_NOT_SUPPORTED
        109 | 232 | 233 | 230 => "EPIPE", // ERROR_BROKEN_PIPE, ERROR_NO_DATA, ERROR_PIPE_NOT_CONNECTED, ERROR_BAD_PIPE
        112 | 39 => "ENOSPC", // ERROR_DISK_FULL, ERROR_HANDLE_DISK_FULL
        145 => "ENOTEMPTY", // ERROR_DIR_NOT_EMPTY
        206 | 111 => "ENAMETOOLONG", // ERROR_FILENAME_EXCED_RANGE, ERROR_BUFFER_OVERFLOW
        267 => "ENOTDIR", // ERROR_DIRECTORY
        1 => "EISDIR", // ERROR_INVALID_FUNCTION
        995 => "ECANCELED", // ERROR_OPERATION_ABORTED
        1921 => "ELOOP", // ERROR_CANT_RESOLVE_FILENAME
        121 | 1460 => "ETIMEDOUT", // ERROR_SEM_TIMEOUT, ERROR_TIMEOUT
        1225 => "ECONNREFUSED", // ERROR_CONNECTION_REFUSED
        1236 | 1235 => "ECONNABORTED", // ERROR_CONNECTION_ABORTED, ERROR_REQUEST_ABORTED
        1232 => "EHOSTUNREACH", // ERROR_HOST_UNREACHABLE
        1231 => "ENETUNREACH", // ERROR_NETWORK_UNREACHABLE
        1227 => "EADDRINUSE", // ERROR_ADDRESS_ALREADY_ASSOCIATED
        1117 | 23 | 31 => "EIO", // ERROR_IO_DEVICE, ERROR_CRC, ERROR_GEN_FAILURE
        21 => "EAGAIN", // ERROR_NOT_READY
        120 => "ENOSYS", // ERROR_CALL_NOT_IMPLEMENTED
        1113 => "EILSEQ", // ERROR_NO_UNICODE_TRANSLATION
        1167 => "ENXIO", // ERROR_DEVICE_NOT_CONNECTED
        10004 => "EINTR", // WSAEINTR
        10009 => "EBADF", // WSAEBADF
        10013 => "EACCES", // WSAEACCES
        10014 => "EFAULT", // WSAEFAULT
        10022 => "EINVAL", // WSAEINVAL
        10024 => "EMFILE", // WSAEMFILE
        10035 => "EAGAIN", // WSAEWOULDBLOCK
        10037 => "EALREADY", // WSAEALREADY
        10038 => "ENOTSOCK", // WSAENOTSOCK
        10039 => "EDESTADDRREQ", // WSAEDESTADDRREQ
        10040 => "EMSGSIZE", // WSAEMSGSIZE
        10041 => "EPROTOTYPE", // WSAEPROTOTYPE
        10042 => "ENOPROTOOPT", // WSAENOPROTOOPT
        10043 => "EPROTONOSUPPORT", // WSAEPROTONOSUPPORT
        10045 => "ENOTSUP", // WSAEOPNOTSUPP
        10047 => "EAFNOSUPPORT", // WSAEAFNOSUPPORT
        10048 => "EADDRINUSE", // WSAEADDRINUSE
        10049 => "EADDRNOTAVAIL", // WSAEADDRNOTAVAIL
        10050 => "ENETDOWN", // WSAENETDOWN
        10051 => "ENETUNREACH", // WSAENETUNREACH
        10053 => "ECONNABORTED", // WSAECONNABORTED
        10054 => "ECONNRESET", // WSAECONNRESET
        10055 => "ENOBUFS", // WSAENOBUFS
        10056 => "EISCONN", // WSAEISCONN
        10057 => "ENOTCONN", // WSAENOTCONN
        10060 => "ETIMEDOUT", // WSAETIMEDOUT
        10061 => "ECONNREFUSED", // WSAECONNREFUSED
        10063 => "ENAMETOOLONG", // WSAENAMETOOLONG
        10065 => "EHOSTUNREACH", // WSAEHOSTUNREACH
        10103 => "ECANCELED", // WSAECANCELLED
        _ => "E_UNKNOWN",
    }
}

/// POSIX error numbers for errors this crate reports itself (not an OS `raw_os_error`): nix (libc) values on Unix, the MSVC CRT `errno.h` values on Windows
/// (Windows has no libc errno table; errors from the OS carry Win32 codes there, named through [`errno_name`]).
pub mod posix {
    macro_rules! codes {
        ($($e:ident = $win:literal),* $(,)?) => {$(
            #[cfg(unix)]
            pub const $e: i32 = nix::errno::Errno::$e as i32;
            #[cfg(windows)]
            pub const $e: i32 = $win;
        )*};
    }
    codes!(EPERM = 1, ENOENT = 2, ESRCH = 3, EIO = 5, EBADF = 9, EACCES = 13, EEXIST = 17, ENOTDIR = 20, EISDIR = 21,
        EINVAL = 22, EFBIG = 27, EROFS = 30, ENOSYS = 40);
}

/// libuv's uv_strerror (Node's util.getSystemErrorMap()) by error name: the text after `ENOENT: ` in Node's UVException message.
/// An unknown name gives `unknown error`.
pub fn errno_text(name: &str) -> &'static str {
    match name {
        "E2BIG" => "argument list too long",
        "EACCES" => "permission denied",
        "EADDRINUSE" => "address already in use",
        "EADDRNOTAVAIL" => "address not available",
        "EAFNOSUPPORT" => "address family not supported",
        "EAGAIN" => "resource temporarily unavailable",
        "EALREADY" => "connection already in progress",
        "EBADF" => "bad file descriptor",
        "EBUSY" => "resource busy or locked",
        "ECANCELED" => "operation canceled",
        "ECONNABORTED" => "software caused connection abort",
        "ECONNREFUSED" => "connection refused",
        "ECONNRESET" => "connection reset by peer",
        "EDESTADDRREQ" => "destination address required",
        "EEXIST" => "file already exists",
        "EFAULT" => "bad address in system call argument",
        "EFBIG" => "file too large",
        "EHOSTUNREACH" => "host is unreachable",
        "EINTR" => "interrupted system call",
        "EINVAL" => "invalid argument",
        "EIO" => "i/o error",
        "EISCONN" => "socket is already connected",
        "EISDIR" => "illegal operation on a directory",
        "ELOOP" => "too many symbolic links encountered",
        "EMFILE" => "too many open files",
        "EMSGSIZE" => "message too long",
        "ENAMETOOLONG" => "name too long",
        "ENETDOWN" => "network is down",
        "ENETUNREACH" => "network is unreachable",
        "ENFILE" => "file table overflow",
        "ENOBUFS" => "no buffer space available",
        "ENODEV" => "no such device",
        "ENOENT" => "no such file or directory",
        "ENOMEM" => "not enough memory",
        "ENOPROTOOPT" => "protocol not available",
        "ENOSPC" => "no space left on device",
        "ENOSYS" => "function not implemented",
        "ENOTCONN" => "socket is not connected",
        "ENOTDIR" => "not a directory",
        "ENOTEMPTY" => "directory not empty",
        "ENOTSOCK" => "socket operation on non-socket",
        "ENOTSUP" => "operation not supported on socket",
        "EOVERFLOW" => "value too large for defined data type",
        "EPERM" => "operation not permitted",
        "EPIPE" => "broken pipe",
        "EPROTO" => "protocol error",
        "EPROTONOSUPPORT" => "protocol not supported",
        "EPROTOTYPE" => "protocol wrong type for socket",
        "ERANGE" => "result too large",
        "EROFS" => "read-only file system",
        "ESPIPE" => "invalid seek",
        "ESRCH" => "no such process",
        "ETIMEDOUT" => "connection timed out",
        "ETXTBSY" => "text file is busy",
        "EXDEV" => "cross-device link not permitted",
        "ENXIO" => "no such device or address",
        "EMLINK" => "too many links",
        "ENOTTY" => "inappropriate ioctl for device",
        "EILSEQ" => "illegal byte sequence",
        "ENODATA" => "no data available",
        "ENOEXEC" => "exec format error",
        _ => "unknown error",
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn names() {
        #[cfg(unix)]
        {
            assert_eq!(super::errno_name(nix::errno::Errno::ENOENT as i32), "ENOENT");
            assert_eq!(super::errno_name(nix::errno::Errno::ECONNREFUSED as i32), "ECONNREFUSED");
        }
        #[cfg(windows)]
        {
            assert_eq!(super::errno_name(3), "ENOENT"); // ERROR_PATH_NOT_FOUND
            assert_eq!(super::errno_name(10061), "ECONNREFUSED"); // WSAECONNREFUSED
        }
        // std's raw_os_error is the code taken here (errno on Unix, Win32 error code on Windows)
        let missing = std::fs::metadata("/lith-io-errno-test/does/not/exist").unwrap_err();
        assert_eq!(super::errno_name(missing.raw_os_error().unwrap()), "ENOENT");
        assert_eq!(super::errno_name(-1), "E_UNKNOWN");
        assert_eq!(super::errno_text("ENOENT"), "no such file or directory");
        assert_eq!(super::errno_text("EXDEV"), "cross-device link not permitted");
        assert_eq!(super::errno_text("E_NOPE"), "unknown error");
    }
}
