//! Geometry of Lapis vector drawing. Geometry only, no GPU:
//!
//! - [`mesh`]: coverage meshes ([`CoverVertex`] / [`CoverMesh`]), snapping and boundary edges, CPU raster (reference). Always present (lapis-gpu uses only this part).
//! - [`data`]: `PathData` (verbs + f32 points), SVG `d` parsing, content hash.
//! - [`flatten`]: flattening to a tolerance, arc length tables, trim (`strokeStart` / `strokeEnd`), dashes.
//! - `tess`: tessellation of fills and strokes (lyon, feature `tess`) → coverage meshes.
//! - [`hit`]: point inside fill (nonzero / evenodd), point inside stroke.
//! - [`paint`]: gradient ramps and sampling formulas (shared by the three backends).
#![forbid(unsafe_code)]

pub mod data;
pub mod flatten;
pub mod hit;
pub mod mesh;
pub mod paint;
#[cfg(feature = "tess")]
pub mod tess;

pub use data::{ParseError, PathBuilder, PathData, Verb};
pub use flatten::{clamp_fill, cull_stroke, dash, flatten, merge, trim, trim_dash, Flat, Polyline};
pub use hit::{hit_fill, hit_stroke, FillRule};
pub use mesh::{Affine, CoverMesh, CoverVertex, Rect};
#[cfg(feature = "tess")]
pub use tess::{fill_triangles, stroke_triangles, Cap, Join, StrokeStyle};
