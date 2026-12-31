//! `lith`: the safe Rust interface of Typelith.
#![forbid(unsafe_code)]

#[cfg(feature = "tokio")]
pub use lith_core::exec::spawn;

#[cfg(feature = "rt")]
pub use lith_macros::export_native as export;
#[cfg(feature = "rt")]
pub use lith_macros::{class, methods, native_entries, native_module, record};
#[cfg(feature = "rt")]
pub use lith_core::kernel::OwnedBytes;
#[cfg(any(feature = "rt", feature = "handoff"))]
pub use lith_core::handoff;
pub use lith_macros::manifest;
/// `#[lith::inlinable]`: a `#[no_mangle] extern "C"` fast path function whose body the compiler takes when reading the `.a`
/// and optimizes with the program (it can be inlined); calls not inlined resolve to the machine code in the `.a`. User app crates may mark it too.
pub use lith_macros::inlinable;

/// The runtime itself (feature runtime): the std form of `lith-runtime`. The `pub use` brings its exports (`lithrt_*`, the manifest section) into the user's staticlib.
#[cfg(feature = "runtime")]
pub use lith_runtime as runtime;
// Nothing names it from Rust: compiled development programs call its `lith_hot_idle`.
#[cfg(feature = "runtime")]
use lith_hot as _;
/// Embed entries (feature embed): `lith_post` / `lith_request_exit` / `lith_reference_clone` / `lith_reference_release`; the C header is in
/// this crate's `include/lith_embed.h`.
#[cfg(feature = "embed")]
pub use lith_core::embed;

#[cfg(feature = "rt")]
#[doc(hidden)]
pub use lith_core::kernel::__native;

#[cfg(feature = "crypto")]
pub use lith_crypto as crypto;
#[cfg(feature = "io")]
pub use lith_io as io;

/// Version of the contract between the compiler and lith in the .a (manifest format, module layout, symbol naming): written into the manifest; the compiler fails when the archives of one link differ (readAbis of packages/compiler/src/driver/project/prefix.ts).
pub const LITH_ABI: u32 = 2;

lith_macros::manifest_abi!("lith", LITH_ABI);
// Without the runtime in it the archive is linked beside one, which has to be of the same ABI.
#[cfg(all(feature = "rt", not(feature = "runtime")))]
lith_core::manifest_library!();

// Capabilities: each enabled feature writes one manifest line. The compiler merges them into the manifest's `features` when reading liblith.a,
// and the frontend reports TSS1038 when a program imports a lith:* the .a cannot provide.
#[cfg(feature = "rt")]
manifest!(r#"{"k":"feature","crate":"lith","name":"rt"}"#);
#[cfg(all(feature = "runtime", any(unix, windows)))]
manifest!(r#"{"k":"feature","crate":"lith","name":"hot"}"#);
#[cfg(feature = "runtime")]
manifest!(r#"{"k":"feature","crate":"lith","name":"runtime"}"#);
#[cfg(feature = "embed")]
manifest!(r#"{"k":"feature","crate":"lith","name":"embed"}"#);
#[cfg(feature = "io")]
manifest!(r#"{"k":"feature","crate":"lith","name":"io"}"#);
#[cfg(feature = "net")]
manifest!(r#"{"k":"feature","crate":"lith","name":"net"}"#);
#[cfg(feature = "fs")]
manifest!(r#"{"k":"feature","crate":"lith","name":"fs"}"#);
#[cfg(feature = "process")]
manifest!(r#"{"k":"feature","crate":"lith","name":"process"}"#);
#[cfg(feature = "crypto")]
manifest!(r#"{"k":"feature","crate":"lith","name":"crypto"}"#);
#[cfg(feature = "intl")]
manifest!(r#"{"k":"feature","crate":"lith","name":"intl"}"#);
#[cfg(feature = "vfs")]
manifest!(r#"{"k":"feature","crate":"lith","name":"vfs"}"#);
#[cfg(feature = "compress")]
manifest!(r#"{"k":"feature","crate":"lith","name":"compress"}"#);
#[cfg(feature = "encoding")]
manifest!(r#"{"k":"feature","crate":"lith","name":"encoding"}"#);
#[cfg(all(feature = "ffi", any(unix, windows)))]
manifest!(r#"{"k":"feature","crate":"lith","name":"ffi"}"#);
#[cfg(feature = "tokio")]
manifest!(r#"{"k":"feature","crate":"lith","name":"tokio"}"#);

#[cfg(feature = "rt")]
extern crate self as lith;
#[cfg(feature = "rt")]
mod rt;
#[cfg(feature = "rt")]
pub use rt::*;
