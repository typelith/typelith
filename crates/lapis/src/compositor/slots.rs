//! Assemble underlays and the hit index in the actual painter walk. Coordinates
//! have already passed through animation, scroll, anchors, fixed layout and snap.
use super::*;
use crate::backend::ExternalFrames;
use lapis_gpu::{Bounds, Corners, PolySprite, Quad, Rgba, TextureId};
use lapis_host::platform_view::{Binding, Bindings, Geometry, HitSnapshot};
use std::sync::Arc;

/// Node → (slot, picture revision). Keeps no frame references.
pub(super) type ExternalRevision = std::collections::HashMap<u64, (u32, Option<u64>)>;

pub(super) struct SlotFrame {
    bindings: Arc<Bindings>,
    external: ExternalFrames,
    hits: HitSnapshot,
}
impl SlotFrame {
    pub(super) fn begin(w: i32, h: i32) -> (Option<Self>, ExternalRevision) {
        let bindings = lapis_host::session::current().slots.snapshot();
        if bindings.is_empty() {
            return (None, ExternalRevision::new());
        }
        let mut external = ExternalFrames::new();
        let mut revision = ExternalRevision::new();
        for (node, slot) in bindings.external_nodes() {
            // Before the picture: one that comes in between is drawn again, never missed.
            revision.insert(node, (slot, lapis_host::external::revision(slot)));
            external.entry(slot).or_insert_with(|| lapis_host::external::latest(slot));
        }
        let hits = HitSnapshot::new(w as usize, h as usize);
        (Some(Self { bindings, external, hits }), revision)
    }
    pub(super) fn finish(self) -> (u64, Option<Arc<HitSnapshot>>, ExternalFrames) {
        (self.bindings.view_revision(), Some(Arc::new(self.hits)), self.external)
    }
}

#[cfg(test)]
pub(super) fn external_revision() -> ExternalRevision {
    SlotFrame::begin(0, 0).1
}

fn radius([l, t, r, b]: [f32; 4], radii: Radii) -> Result<f32, &'static str> {
    if !uniform(&radii) {
        return Err("asymmetric-radius");
    }
    Ok(fit_radii(l, t, r, b, radii)[0].max(0.))
}
/// The middle part of a w × h picture that has the shape of the node, in its pixels.
fn cover(w: f32, h: f32, [l, t, r, b]: [f32; 4]) -> Bounds {
    let scale = (w / (r - l).max(1e-3)).min(h / (b - t).max(1e-3));
    let (sw, sh) = (((r - l) * scale).min(w), ((b - t) * scale).min(h));
    Bounds::new((w - sw) / 2., (h - sh) / 2., sw, sh)
}
impl Comp {
    pub(super) fn paint_slot(&mut self, n: u32, bounds: [f32; 4], radii: Radii, opacity: f32) {
        let Some(frame) = &mut self.slots else { return };
        let node = &self.nodes[n as usize];
        let id = node.id as u64 | ((self.node_high.get(&n).copied().unwrap_or(0) as u64) << 32);
        let binding = frame.bindings.get(id);
        if let Some(Binding::External(slot)) = binding {
            // Metal's own textures: the whole one, in units of its size. Others fill the node like `object-fit: cover`.
            let src = frame.external[&slot].as_ref().map_or(Bounds::new(0., 0., 1., 1.), |f| cover(f.width as f32, f.height as f32, bounds));
            self.list.scene.poly(TextureId::External(slot), PolySprite {
                bounds: crate::scene::bounds(bounds), src,
                opacity, level: 0., _pad: [0.; 2], mask: self.list.mask(),
            });
        }
        // A Lapis draw below the first platform slot cannot obscure one.
        // External-only sessions never need to walk the ancestor chain.
        if binding != Some(Binding::Underlay) && !frame.hits.has_slots() {
            return;
        }
        let mut interactive = node.flags & HIT_THROUGH == 0;
        let mut ancestor = n;
        let mut complex = false;
        while ancestor != 0 {
            let a = &self.nodes[ancestor as usize];
            if a.flags & (INERT | EXITING) != 0 {
                interactive = false;
            }
            complex |= a.clip_path.is_some()
                || color::wrap_deg(a.add_loop(Prop::Rotate, self.now)) != 0.;
            ancestor = a.parent;
        }
        let native = binding == Some(Binding::Underlay);
        if !interactive && !native {
            return;
        }
        let c = self.clip;
        let clip = [c.x0, c.y0, c.x1, c.y1].map(f64::from);
        let geometry = || -> Result<Geometry, &'static str> {
            if complex {
                return Err("path-or-rotation");
            }
            if native && opacity != 1. {
                return Err("group-opacity");
            }
            if !bounds.iter().all(|v| v.is_finite())
                || bounds[2] <= bounds[0]
                || bounds[3] <= bounds[1]
            {
                return Err("invalid-bounds");
            }
            let mut g = Geometry {
                bounds: bounds.map(f64::from),
                clip,
                radius: radius(bounds, radii)?.into(),
                ..Default::default()
            };
            if let Some(rounded) = self.list.platform_clip()? {
                g.rounded = rounded.bounds.map(f64::from);
                g.clip_radius = radius(rounded.bounds, rounded.radii)?.into();
            }
            Ok(g)
        };
        match geometry() {
            Ok(mut g) => {
                if native {
                    g.node = id;
                    self.list.scene.destination_out(Quad::fill(
                        crate::scene::bounds(bounds), Corners::all(g.radius as f32), Rgba::from_u32(u32::MAX), self.list.mask(),
                    ));
                }
                frame.hits.push(g, interactive);
            }
            Err(reason) => {
                if native {
                    // Once for a node and a reason: this comes with every frame that is painted.
                    static SAID: std::sync::LazyLock<parking_lot::Mutex<std::collections::HashSet<(u64, &str)>>> = std::sync::LazyLock::new(Default::default);
                    if SAID.lock().insert((id, reason)) {
                        eprintln!("lith: PlatformViewSlot rejected node={id} reason={reason}");
                    }
                }
                // Unsupported covering geometry must never leak taps into an
                // underlay. A transformed layer has no axis-aligned hit box.
                if interactive {
                    let area = if complex || self.list.platform_clip().is_err() {
                        [0., 0., f64::MAX, f64::MAX]
                    } else {
                        bounds.map(f64::from)
                    };
                    frame.hits.push(
                        Geometry {
                            bounds: area,
                            clip: area,
                            ..Default::default()
                        },
                        true,
                    );
                }
            }
        }
    }
}
