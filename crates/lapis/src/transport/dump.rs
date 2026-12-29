//! Stable scene trace. Select fields directly from typed commands so a
//! change in Rust layout cannot change a trace or expose a resource.
#![forbid(unsafe_code)]
use super::frame::{FrameOp, FrameSeg};
use crate::wire::{debug_op_name, LoopKey, Motion};
use serde_json::{json, Value};

fn motion(v: &mut Vec<Value>, m: Motion) {
    v.push(json!(m.kind));
    v.extend([m.duration, m.p0, m.p1, m.p2, m.p3].map(|n| json!(f64::from(n))));
}

fn keys(v: &mut Vec<Value>, keys: &[LoopKey]) {
    for k in keys {
        v.extend([k.offset, k.value, k.x1, k.y1, k.x2, k.y2].map(|n| json!(f64::from(n))));
    }
}

pub(super) fn format_debug(seg: &FrameSeg) -> String {
    use FrameOp::*;
    let mut out = Vec::new();
    for op in seg.ops() {
        let id = op.id();
        let code = op.code();
        let mut v = Vec::new();
        macro_rules! fields {
            ($($n:expr),+) => {{ $(v.push(json!($n));)+ }};
        }
        match op {
            Insert(_, parent, before) => fields!(parent, before),
            Remove(r) => {
                fields!(r.opacity, r.dx, r.dy, r.scale);
                motion(&mut v, r.motion);
            }
            SetBox(r) => {
                fields!(r.x, r.y, r.w, r.h, r.opacity, r.flags);
                motion(&mut v, r.motion);
            }
            SetPaint(r) => {
                fields!(r.background, r.borderColor, r.borderWidth, r.radius, r.shadowColor,
                    r.shadowX, r.shadowY, r.shadowBlur, r.shadowSpread, r.ringColor,
                    r.ringWidth, r.ringOffset, r.ringOffsetColor, r.anim);
                motion(&mut v, r.motion);
                let radii = [r.radiusTopLeft, r.radiusTopRight, r.radiusBottomRight, r.radiusBottomLeft];
                if radii.iter().any(|&n| n != 0.) { v.extend(radii.map(|n| json!(n))); }
            }
            SetGlyphs(r, glyphs) => {
                fields!(r.color, r.size, r.font, r.count);
                for g in glyphs { fields!(g.glyph, g.x, g.y); }
                motion(&mut v, r.motion);
            }
            Loop(r, k) => {
                fields!(r.prop, r.flags, r.period, r.count);
                keys(&mut v, k);
            }
            Animate(r) => {
                fields!(r.prop, r.flags, r.from, r.target, r.velocity);
                motion(&mut v, r.motion);
                if r.delay != 0. { fields!(r.delay); }
            }
            ExitLease(r) => fields!(r.ticket),
            Delay(r) => fields!(r.delay),
            AnimateColor(r) => {
                fields!(r.slot, r.flags, r.from, r.target, r.delay);
                motion(&mut v, r.motion);
            }
            Keyframes(r, k) => {
                fields!(r.prop, r.flags, r.period, r.count, r.iterations, r.direction, r.fill, r.delay);
                keys(&mut v, k);
            }
            UploadFont(r) => fields!(r.count),
            InlinePaint(r, shapes) => {
                fields!(r.count);
                for s in shapes { fields!(s.kind, s.color, s.x, s.y, s.w, s.h, s.a, s.b, s.c, s.d); }
            }
            UploadImage(r) => fields!(r.w, r.h),
            SetImage(r) => fields!(r.image, r.dx, r.dy, r.dw, r.dh, r.cx0, r.cy0, r.cx1, r.cy1),
            Anchor(r) => fields!(r.anchor, r.mode, r.gap, r.pad, r.rect[0], r.rect[1], r.rect[2], r.rect[3]),
            Scrollable(r) => fields!(r.contentW, r.contentH, r.friction, r.flags),
            ValueCreate(r) | ValueSet(r) | ValueSubscribe(r) => fields!(r.flags, r.value),
            ValueAnimate(r) => {
                fields!(r.flags, r.delay, r.from, r.target, r.velocity);
                motion(&mut v, r.motion);
            }
            ValueKeyframes(r, k) => {
                fields!(r.count, r.period, r.iterations, r.direction, r.delay);
                keys(&mut v, k);
            }
            ValueBind(r) => fields!(r.prop, r.vid),
            UploadProgram(r) => fields!(r.nIn, r.nOut, r.nRegs, r.nConst, r.nCode),
            ValueDerive(r, ids) => {
                fields!(r.prog, r.nIn, r.nOut);
                v.extend(ids.iter().map(|n| json!(n)));
            }
            ValueBuiltin(r) => fields!(r.kind, r.source, r.p0, r.p1, r.p2),
            BindGesture(r, snaps) => {
                fields!(r.kind, r.flags, r.vx, r.vy, r.threshold, r.elastic, r.minX, r.maxX,
                    r.minY, r.maxY, r.minScale, r.maxScale, r.release.p0, r.release.p1,
                    r.release.p2, r.friction, r.nSnap);
                v.extend(snaps.iter().map(|n| json!(n)));
            }
            GestureCtl(r) => fields!(r.action, r.press),
            UploadPath(r) => fields!(r.nverbs, r.npoints),
            UploadGradient(r, stops) => {
                fields!(r.kind, r.units, r.spread, r.count, r.p0, r.p1, r.p2, r.p3, r.p4, r.p5);
                for pair in stops.as_chunks::<2>().0.iter().take(r.count as usize) {
                    fields!(f32::from_bits(pair[0]), pair[1]);
                }
            }
            SetClip(r) => fields!(r.path, r.flags, r.m0, r.m1, r.m2, r.m3, r.m4, r.m5),
            SetPath(r, dash) => {
                fields!(r.path, r.flags, r.fill, r.stroke, r.strokeWidth, r.miterLimit, r.capJoin,
                    r.start, r.end, r.dashOffset, r.m0, r.m1, r.m2, r.m3, r.m4, r.m5, r.anim);
                motion(&mut v, r.motion);
                fields!(r.dashCount);
                v.extend(dash.iter().map(|n| json!(n)));
            }
            UploadIcons(r) => fields!(r.count),
            Sticky(r) => fields!(r.scroll, r.top, r.right, r.bottom, r.left, r.minX, r.minY, r.maxX, r.maxY),
            SetTextRun(r, glyphs) => {
                fields!(r.color, r.size, r.flags, r.count);
                for g in glyphs { fields!(g.face, g.glyph, g.x, g.y); }
                motion(&mut v, r.motion);
            }
            EditLayer(r, rects) => {
                fields!(r.sessionID, r.revision, r.layoutSeq, r.flags, r.nsel, r.nmark, r.selColor, r.inactiveColor,
                    r.caretColor, r.caretX, r.caretY, r.caretW, r.caretH, r.blinkOn, r.blinkOff);
                fields!(r.extent[0], r.extent[1], r.extent[2], r.extent[3]);
                for e in rects { fields!(e.x, e.y, e.w, e.h); }
            }
            Create(_) | Detach(_) | SetRoot(_)
            | ReleaseImage(_) | ReleasePath(_) | ReleaseGradient(_) | ValueStop(_) | ValueRelease(_) => {}
        }
        let name = debug_op_name(code);
        let name = if name == "unknown" { code.to_string() } else { name.to_owned() };
        out.push(json!({"op": name, "id": id, "v": v}));
    }
    serde_json::to_string(&out).expect("scene trace serializes")
}

#[cfg(test)]
mod tests {
    use super::super::Transaction;

    #[test]
    fn trace_uses_wire_names_and_field_order() {
        let mut tx = Transaction::new();
        tx.create(0x0100_0001).unwrap();
        tx.insert(0x0100_0002, 0x0100_0001, 0).unwrap();
        tx.delay(0x0100_0002, 0.1).unwrap();
        let got: serde_json::Value = serde_json::from_str(&tx.format_debug()).unwrap();
        assert_eq!(got, serde_json::json!([
            {"op":"create","id":16777217,"v":[]},
            {"op":"insert","id":16777218,"v":[16777217,0]},
            {"op":"delay","id":16777218,"v":[0.10000000149011612]}
        ]));
    }
}
