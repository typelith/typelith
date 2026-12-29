//! Managed interface of `<Path>` / `<Svg>` (the adapter's setPathData / setPathAttrs / setClipPath).
use super::LapisCompositor;

#[cfg_attr(feature = "rt", lith::methods)]
impl LapisCompositor {
    /// `d` (SVG path syntax); empty string = no path. Returns the byte position of a parse error, −1 without one (on error the part before it is drawn, as in SVG).
    pub fn set_path_data(&mut self, node: f64, d: &str) -> f64 {
        match self.ui.set_path_data(node as i64, if d.is_empty() { None } else { Some(d) }) {
            Some(at) => at as f64,
            None => -1.0,
        }
    }
    /// Other attributes (encoding of Attrs::from_nums in crates/lapis/src/ui/path.rs).
    pub fn set_path_attrs(&mut self, node: f64, nums: Vec<f64>) {
        self.ui.set_path_attrs(node as i64, &nums);
    }
    /// clipPath (any node): empty `d` removes it; non-zero `evenodd` uses the evenodd clip rule. Returns the byte position of a parse error, −1 without one.
    pub fn set_clip_path(&mut self, node: f64, d: &str, evenodd: f64) -> f64 {
        match self.ui.set_clip_path(node as i64, if d.is_empty() { None } else { Some(d) }, evenodd != 0.0) {
            Some(at) => at as f64,
            None => -1.0,
        }
    }
}
