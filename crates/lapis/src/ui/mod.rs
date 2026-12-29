//! The UI producer side owned by a session.
#![forbid(unsafe_code)]
pub(crate) mod environment;
pub mod extras;
pub mod resolved;
pub mod style;
#[cfg(test)]
mod tests;
pub mod motion_params;
pub mod motion_state;
pub mod hit_test;
pub mod text;
pub mod scene;
pub mod motion_tracks;
pub mod submit;
// UI worker side of <Path> (geometry, attributes, paint resolution, SetPath, hit testing)
pub mod path;


mod font_key;
pub mod tree;
pub(crate) mod moves;
// Taffy is the sole layout backend.
mod taffy;
mod text_layout;
// Text geometry snapshot after final layout (read-only over layout results)
mod text_geometry;
#[cfg(test)]
mod ext_unicode;
// Inline rich text (paragraph model, line breaking, line boxes, fragment table and painting)
pub(crate) mod inline;

pub mod producer;
pub mod scroll;
// Semantic records + geometry → AccessKit TreeUpdate
pub mod semantics;
pub mod semantics_text;
pub mod platform_text;
