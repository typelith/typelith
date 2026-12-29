//! Style animation parameters and owned keyframe commands. The transport adapter
//! serializes these into existing Loop/Keyframes records without raw pointers.
use super::style::*;
use crate::wire::{KeyFill, LoopFlag, Prop};
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Params {
    pub duration: f32,
    pub delay: f32,
    pub iterations: f32,
    pub direction: u32,
    pub fill: u32,
    pub curve: [f32; 4],
}
pub fn curve_of(e: u8, custom: [f32; 4]) -> [f32; 4] {
    if e == 5 {
        return custom;
    }
    [
        if e == 1 || e == 3 {
            0.4
        } else if e == 4 {
            0.25
        } else {
            0.0
        },
        if e == 4 { 0.1 } else { 0.0 },
        if e == 0 || e == 1 {
            1.0
        } else if e == 4 {
            0.25
        } else {
            0.2
        },
        1.0,
    ]
}
pub fn resolve(s: &StyleProps, a: u32) -> Params {
    let tw = a == ANIM_ENTER || a == ANIM_EXIT;
    let m = s.mask3;
    let duration = if m & M_ADURATION != 0 {
        s.a_duration
    } else if tw {
        if s.mask & B_DURATION != 0 && m & M_DUR_DEFAULT == 0 {
            s.duration as f32
        } else {
            150.0
        }
    } else {
        0.0
    };
    let delay = if m & M_ADELAY != 0 {
        s.a_delay
    } else if tw && m & M_DELAY != 0 {
        s.delay
    } else {
        0.0
    };
    let curve = if m & M_AEASE != 0 {
        curve_of(s.a_ease, [s.ax1, s.ay1, s.ax2, s.ay2])
    } else if tw && s.mask & B_EASE != 0 && m & M_EASE_DEFAULT == 0 {
        curve_of(s.ease, [s.ex1, s.ey1, s.ex2, s.ey2])
    } else {
        curve_of(4, [0.0; 4])
    };
    Params {
        duration,
        delay,
        curve,
        iterations: if m & M_AITER != 0 { s.a_iter } else { 1.0 },
        direction: if m & M_ADIR != 0 { s.a_dir as u32 } else { 0 },
        fill: if m & M_AFILL != 0 {
            s.a_fill as u32
        } else if tw {
            KeyFill::Forwards
        } else {
            KeyFill::None
        },
    }
}
fn mix(mut h: u32, v: u32) -> u32 {
    for byte in v.to_le_bytes() {
        h = (h ^ byte as u32).wrapping_mul(16777619);
    }
    h
}
pub fn animation_key(s: &StyleProps, a: u32) -> u32 {
    let p = resolve(s, a);
    let mut h = 2166136261;
    for v in [
        a,
        p.duration.to_bits(),
        p.delay.to_bits(),
        p.iterations.to_bits(),
        p.direction | (p.fill << 8),
        p.curve[0].to_bits(),
        p.curve[1].to_bits(),
        p.curve[2].to_bits(),
        p.curve[3].to_bits(),
    ] {
        h = mix(h, v);
    }
    if a == ANIM_ENTER || a == ANIM_EXIT {
        let enter = a == ANIM_ENTER;
        h = mix(h, s.mask3 & if enter { M_ENTER } else { M_EXIT });
        let values = if enter {
            [s.in_o, s.in_s, s.in_r, s.in_x, s.in_y]
        } else {
            [s.out_o, s.out_s, s.out_r, s.out_x, s.out_y]
        };
        for v in values {
            h = mix(h, v.to_bits());
        }
        h = mix(
            h,
            if enter {
                s.in_x_mode as u32 | ((s.in_y_mode as u32) << 8)
            } else {
                s.out_x_mode as u32 | ((s.out_y_mode as u32) << 8)
            },
        );
    }
    h
}
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Key {
    pub offset: f32,
    pub value: f32,
    pub curve: [f32; 4],
}
#[derive(Clone, Debug, PartialEq)]
pub struct Track {
    pub id: u32,
    pub prop: u32,
    pub flags: u32,
    pub loop_record: bool,
    pub params: Params,
    pub keys: Vec<Key>,
}
fn key(offset: f32, value: f32, curve: [f32; 4]) -> Key {
    Key {
        offset,
        value,
        curve,
    }
}
pub fn clear_tracks(id: u32, loop_record: bool) -> Vec<Track> {
    vec![Track {
        id,
        prop: Prop::Count,
        flags: 0,
        loop_record,
        params: Params {
            duration: 0.0,
            delay: 0.0,
            iterations: 0.0,
            direction: 0,
            fill: 0,
            curve: [0.0; 4],
        },
        keys: vec![],
    }]
}
pub fn builtin(id: u32, animation: u32) -> Vec<Track> {
    let mut tracks = vec![];
    let mut add = |prop, flags, duration, keys| {
        tracks.push(Track {
            id,
            prop,
            flags,
            loop_record: true,
            params: Params {
                duration,
                delay: 0.0,
                iterations: 0.0,
                direction: 0,
                fill: 0,
                curve: [0.0; 4],
            },
            keys,
        })
    };
    let linear = [0.0, 0.0, 1.0, 1.0];
    let out = [0.0, 0.0, 0.2, 1.0];
    match animation {
        1 => add(
            Prop::Rotate,
            0,
            1000.0,
            vec![key(0.0, 0.0, linear), key(1.0, 360.0, linear)],
        ),
        2 => {
            for prop in Prop::ScaleX..=Prop::Opacity {
                let end = if prop == Prop::Opacity { 0.0 } else { 2.0 };
                add(
                    prop,
                    0,
                    1000.0,
                    vec![key(0.0, 1.0, out), key(0.75, end, out), key(1.0, end, out)],
                );
            }
        }
        3 => {
            let c = [0.4, 0.0, 0.6, 1.0];
            add(
                Prop::Opacity,
                0,
                2000.0,
                vec![key(0.0, 1.0, c), key(0.5, 0.5, c), key(1.0, 1.0, c)],
            );
        }
        4 => {
            let c = [0.8, 0.0, 1.0, 1.0];
            add(
                Prop::Y,
                LoopFlag::RelHeight,
                1000.0,
                vec![key(0.0, -0.25, c), key(0.5, 0.0, out), key(1.0, -0.25, c)],
            );
        }
        _ => {}
    }
    tracks
}
pub fn enter_exit(
    id: u32,
    s: &StyleProps,
    enter: bool,
    size: [f64; 2],
    font_scale: f64,
    params: Params,
) -> Vec<Track> {
    let mut out = vec![];
    let mut add = |prop, v, identity| {
        out.push(Track {
            id,
            prop,
            flags: 0,
            loop_record: false,
            params,
            keys: vec![
                key(0.0, if enter { v } else { identity }, params.curve),
                key(1.0, if enter { identity } else { v }, params.curve),
            ],
        })
    };
    if s.mask3 & if enter { M_INO } else { M_OUTO } != 0 {
        add(Prop::Opacity, if enter { s.in_o } else { s.out_o }, 1.0);
    }
    if s.mask3 & if enter { M_INS } else { M_OUTS } != 0 {
        let v = if enter { s.in_s } else { s.out_s };
        add(Prop::ScaleX, v, 1.0);
        add(Prop::ScaleY, v, 1.0);
    }
    if s.mask3 & if enter { M_INR } else { M_OUTR } != 0 {
        add(Prop::Rotate, if enter { s.in_r } else { s.out_r }, 0.0);
    }
    for (prop, bit, v, mode, dimension) in if enter {
        [
            (Prop::X, M_INX, s.in_x, s.in_x_mode, size[0]),
            (Prop::Y, M_INY, s.in_y, s.in_y_mode, size[1]),
        ]
    } else {
        [
            (Prop::X, M_OUTX, s.out_x, s.out_x_mode, size[0]),
            (Prop::Y, M_OUTY, s.out_y, s.out_y_mode, size[1]),
        ]
    } {
        if s.mask3 & bit != 0 {
            add(
                prop,
                match mode {
                    1 => (v as f64 * dimension) as f32,
                    2 => (v as f64 * font_scale) as f32,
                    _ => v,
                },
                0.0,
            );
        }
    }
    out
}
/// The numeric style keyframe table is validated before any command is returned.
/// Width-relative flag 2 is baked into values; height remains a compositor flag.
pub fn custom(id: u32, table: &[f64], width: f64, params: Params) -> Option<Vec<Track>> {
    let mut q = 1;
    let tracks = *table.first()? as usize;
    if tracks > table.len() / 3 {
        return None;
    }
    let mut out = Vec::with_capacity(tracks);
    for _ in 0..tracks {
        let head = table.get(q..q + 3)?;
        let prop = head[0] as u32;
        let flags = head[1] as u32;
        let count = head[2] as usize;
        q += 3;
        let data = table.get(q..q.checked_add(count.checked_mul(7)?)?)?;
        let mul = if flags & 2 != 0 { width } else { 1.0 };
        let keys = data
            .as_chunks::<7>().0.iter()
            .map(|k| {
                key(
                    k[0] as f32,
                    (k[1] * mul) as f32,
                    if k[2] != 0.0 {
                        [k[3] as f32, k[4] as f32, k[5] as f32, k[6] as f32]
                    } else {
                        params.curve
                    },
                )
            })
            .collect();
        out.push(Track {
            id,
            prop,
            flags: flags & LoopFlag::RelHeight,
            loop_record: false,
            params,
            keys,
        });
        q += count * 7;
    }
    Some(out)
}
fn width_relative(table: &[f64]) -> bool {
    let mut q = 1;
    (0..table.first().map_or(0, |&n| n as usize)).any(|_| {
        let Some(&[_, flags, count]) = table.get(q..q + 3) else { return false };
        q += 3 + count as usize * 7;
        flags as u32 & 2 != 0
    })
}
/// Initial finite animations are skipped unless they retain a final value.
pub fn initial_params(mut p: Params, animation: u32, instant: bool) -> Option<Params> {
    if instant && p.iterations > 0.0 {
        if animation == ANIM_ENTER || p.fill & KeyFill::Forwards == 0 {
            return None;
        }
        p.duration = 0.001;
        p.delay = 0.0;
    }
    if p.duration <= 0.0 || p.duration.is_nan() {
        p.duration = 0.001;
    }
    Some(p)
}

/// One live node's style-owned tracks; the scene resets this on handle reuse.
#[derive(Clone, Default)]
pub struct State {
    builtin: u32,
    animation: u32,
    key: u32,
}
impl State {
    pub fn exit_ms(&self, s: &StyleProps) -> f64 {
        if s.animation as u32 != ANIM_EXIT
            || (self.animation == ANIM_EXIT && self.key == animation_key(s, ANIM_EXIT))
        {
            return 0.0;
        }
        let p = resolve(s, ANIM_EXIT);
        if p.iterations > 0.0 {
            (p.delay + p.duration * p.iterations) as f64
        } else {
            0.0
        }
    }
    /// `table` is the keyframe data for animation-KF_BASE (not a wire buffer).
    /// Return None on malformed data without changing the remembered animation.
    pub fn update(
        &mut self,
        id: u32,
        s: &StyleProps,
        instant: bool,
        size: [f64; 2],
        font_scale: f64,
        table: &[f64],
    ) -> Option<Vec<Track>> {
        let a = s.animation as u32;
        if self.animation == 0 && a <= 4 {
            if self.builtin == a {
                return Some(vec![]);
            }
            let mut out = if self.builtin != 0 {
                clear_tracks(id, true)
            } else {
                vec![]
            };
            out.extend(builtin(id, a));
            self.builtin = a;
            return Some(out);
        }
        // width-relative keyframes are sent as lengths: another width is another animation
        let width = if a > 4 && a != ANIM_ENTER && a != ANIM_EXIT && width_relative(table) { (size[0] as f32).to_bits() } else { 0 };
        let key = if a > 4 { animation_key(s, a) ^ width } else { 0 };
        if a > 4 && a == self.animation && key == self.key {
            return Some(vec![]);
        }
        let mut out = vec![];
        if self.builtin != 0 {
            out.extend(clear_tracks(id, true));
        }
        if self.animation != 0 {
            out.extend(clear_tracks(id, false));
        }
        if a > 0 && a <= 4 {
            out.extend(builtin(id, a));
        } else if a > 4 {
            if let Some(p) = initial_params(resolve(s, a), a, instant) {
                if a == ANIM_ENTER || a == ANIM_EXIT {
                    out.extend(enter_exit(id, s, a == ANIM_ENTER, size, font_scale, p));
                } else {
                    out.extend(custom(id, table, size[0], p)?);
                }
            }
        }
        self.builtin = if a <= 4 { a } else { 0 };
        self.animation = if a > 4 { a } else { 0 };
        self.key = key;
        Some(out)
    }
}

#[cfg(test)]
#[test]
fn width_relative_keyframes_follow_the_width() {
    let s = StyleProps { animation: 100, ..Default::default() };
    // one track (X, width-relative) of two keys
    let table = [1.0, Prop::X as u32 as f64, 2.0, 2.0, 0.0, -1.0, 0.0, 0.0, 0.0, 0.0, 0.0, 1.0, 1.0, 0.0, 0.0, 0.0, 0.0, 0.0];
    let mut state = State::default();
    let mut ends = |width: f64| state.update(1, &s, false, [width, 10.0], 1.0, &table).unwrap()
        .iter().filter(|t| t.prop == Prop::X).flat_map(|t| t.keys.last().map(|k| k.value)).collect::<Vec<_>>();
    assert_eq!(ends(100.0), [100.0]);
    assert_eq!(ends(100.0), [] as [f32; 0]);
    assert_eq!(ends(200.0), [200.0]);
}
