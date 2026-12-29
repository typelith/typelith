//! Root of liblith.a: the runtime and the full set of built-in capabilities in one staticlib: one build, one std,
//! one allocator, one panic handler. Exports and manifests are provided by each crate; `pub use` makes rustc actually link them (a crate only listed in Cargo.toml
//! and not used is not in the artifact). The manifest and inlinable function records are written by each crate into the manifest section at compile time; the compiler merges them and takes bitcode when reading the .a (packages/compiler/src/driver/project/prefix.ts).
#![forbid(unsafe_code)]

#[cfg(all(target_os = "linux", feature = "superset"))]
pub use lapis_av;
pub use lith;
pub use lith_barcode;
pub use lith_db_sqlite;
pub use lith_http23;
pub use lith_image;
pub use lith_loro;
#[cfg(feature = "superset")]
pub use {lith_core_napi, lith_db_mysql, lith_db_postgres};
#[cfg(target_os = "linux")]
pub use lith_dbus;
#[cfg(windows)]
pub use lith_winrt;
#[cfg(target_os = "macos")]
pub use lith_swift;

/// The program's Rust global allocator goes through lithalloc_* (the same allocator as the runtime, chosen by --allocator). Installed only in the program's root crate: in a library crate it would be
/// installed into other packages' test binaries through feature unification and fail to link. A user's own root crate copies this line.
#[global_allocator]
static ALLOCATOR: lith::runtime::RuntimeAllocator = lith::runtime::RuntimeAllocator;

#[cfg(feature = "superset")]
pub use lith_presentation;
