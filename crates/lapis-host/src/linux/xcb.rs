//! A libxcb connection for `VK_KHR_xcb_surface`. The kernel speaks
//! X11 through x11rb's pure Rust connection, but Vulkan's X11 WSI takes an
//! `xcb_connection_t*`. As `RawSurface::X11` says, the swapchain opens its own
//! connection to the same display (X window ids are server-global). libxcb is
//! dlopen'ed here, so a box without it only loses the Vulkan path.
use libloading::Library;
use std::ffi::{c_char, c_int, c_void, CString};

type Disconnect = unsafe extern "C" fn(*mut c_void);

pub struct XcbConnection {
    conn: *mut c_void,
    disconnect: Disconnect,
    // Unloaded after Drop has disconnected.
    _lib: Library,
}

// libxcb connections are thread-safe; the handle is only passed to Vulkan.
unsafe impl Send for XcbConnection {}
unsafe impl Sync for XcbConnection {}

impl XcbConnection {
    /// Connects to `display` (a `DISPLAY` value; empty = `$DISPLAY`).
    pub fn connect(display: &str) -> Result<Self, String> {
        let name = CString::new(display).map_err(|_| "display name contains NUL".to_string())?;
        // SAFETY: libxcb's initializers have no preconditions; the symbols are
        // the stable libxcb C ABI and are called with their C signatures.
        unsafe {
            let lib = Library::new("libxcb.so.1").map_err(|e| format!("libxcb.so.1: {e}"))?;
            let connect = *lib
                .get::<unsafe extern "C" fn(*const c_char, *mut c_int) -> *mut c_void>(b"xcb_connect\0")
                .map_err(|e| e.to_string())?;
            let has_error = *lib
                .get::<unsafe extern "C" fn(*mut c_void) -> c_int>(b"xcb_connection_has_error\0")
                .map_err(|e| e.to_string())?;
            let disconnect = *lib.get::<Disconnect>(b"xcb_disconnect\0").map_err(|e| e.to_string())?;
            let ptr = if display.is_empty() { std::ptr::null() } else { name.as_ptr() };
            // xcb_connect never returns NULL: a failed connection is a static
            // error object that xcb_disconnect accepts.
            let conn = connect(ptr, std::ptr::null_mut());
            if conn.is_null() {
                return Err("xcb_connect failed".into());
            }
            let code = has_error(conn);
            if code != 0 {
                disconnect(conn);
                return Err(format!("xcb_connect: error {code}"));
            }
            Ok(Self { conn, disconnect, _lib: lib })
        }
    }

    /// The `xcb_connection_t*`, valid while `self` lives.
    pub fn raw(&self) -> *mut c_void {
        self.conn
    }
}

impl Drop for XcbConnection {
    fn drop(&mut self) {
        // SAFETY: `conn` came from xcb_connect and is disconnected once.
        unsafe { (self.disconnect)(self.conn) }
    }
}
