//! Lapis text editing core.
//!
//! A pure Rust structure shared by all platforms: the platform glue (macOS `NSTextInputClient`, iOS `UITextInput`, Android `InputConnection`) only
//! translates system protocols into calls on [`EditCore`]; headless and test hosts use [`platform::VirtualPlatform`] to play the platform main thread.
//!
//! - [`EditCore`]: text (UTF-16), selection, composition range, revision, operation log, synchronous filtering, undo stack.
//! - [`protocol`]: `(sessionId, rev)` messages and rebasing of rewrites.
//! - [`geometry`]: per-paragraph geometry snapshots and O(log n) queries.
//! - [`selection`]: the selection model of an input field.
//! - [`surface`]: the macOS `NSTextInputClient` bridge: NSRange, coordinate conversion, command table, key routing, context menu state.
//! - [`ios`]: the iOS `UITextInput` bridge: view-addressed sessions (active, resident, read-only), foreign positions, `inputDelegate` will/did and the
//!   main thread pump, view lifetime, keyboard traits, autofill groups, keyboard notification filtering and curves, view placement from the T0 text slot.
//! - [`script`]: replay of scripted platform callback sequences.
#![forbid(unsafe_code)]

pub mod buffer;
pub mod clipboard;
pub mod core;
pub mod filter;
pub mod geometry;
pub mod handles;
pub mod ios;
pub mod keymap;
pub mod surface;
pub mod op;
pub mod platform;
pub mod protocol;
pub mod script;
pub mod seg;
pub mod selection;
pub mod session;
pub mod undo;

pub use crate::core::{Direction, EditCore, FieldConfig, Granularity};
pub use filter::{Charset, Filter, FilterSet};
pub use geometry::{Affine2, Cluster, FieldTransform, LineGeom, ParaGeom, Rect, RunKind, RunMap, TextGeometry};
pub use op::{InputType, Op, Origin, COMP_APART, COMP_END, COMP_START, COMP_UPDATE};
pub use protocol::{DeltaBatch, Rewrite, RewriteResult, RewriteStatus};
pub use selection::{Affinity, Selection};

/// Convenience UTF-16 conversion (for tests and glue).
pub fn utf16(s: &str) -> Vec<u16> {
    s.encode_utf16().collect()
}
pub mod rich;
