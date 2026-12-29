//! Transport adapter. Build a fresh transaction so encoding failures never
//! append a partial scene to a caller's transaction.
use super::{motion_tracks::Track, scene::Command};
use crate::{
    transport::{Result, Transaction},
    wire::*,
};
pub fn transaction(commands: &[Command], reduced: bool) -> Result<Transaction> {
    let mut tx = Transaction::new();
    tx.set_reduced_motion(reduced);
    for command in commands {
        append(&mut tx, command)?;
    }
    Ok(tx)
}
pub(super) fn append(tx: &mut Transaction, command: &Command) -> Result<()> {
    match *command {
        Command::Animate(r) => tx.animate(r.id, r),
        Command::Image(r) => tx.set_image(r.id, r),
        Command::Anchor(r) => tx.anchor(r.id, r),
        Command::Sticky(r) => tx.sticky(r.id, r),
        Command::Scroll(r) => tx.scrollable(r.id, r),
        Command::ReleaseImage(id) => tx.release_image(id),
        Command::TextRun(r, ref glyphs) => tx.text_run(r.id, r, glyphs),
        Command::Glyphs(r, ref glyphs) => tx.glyphs(r.id, r, glyphs),
        Command::Track(ref track) => append_track(tx, track),
        Command::Create(id) => tx.create(id),
        Command::Root(id) => tx.set_root(id),
        Command::Insert { id, parent, before } => tx.insert(id, parent, before),
        Command::ExitLease { id, ticket } => tx.exit_lease(id, ticket),
        Command::Delay { id, ms } => tx.delay(id, ms),
        Command::Box(r) => tx.set_box(r.id, r),
        Command::Paint(r) => tx.set_paint(r.id, r),
        Command::InlinePaint(r, ref shapes) => tx.inline_paint(r.id, r, shapes),
        Command::ValueWrite { vid, value, smooth: true } => {
            let motion = super::motion_params::curve(300.0, 0.25, 0.1, 0.25, 1.0);
            tx.value_animate(vid, ValueAnimRec { flags: AnimFlag::NoEnd, target: value, motion, ..Default::default() })
        }
        Command::ValueWrite { vid, value, smooth: false } => tx.value_set(vid, 0, value),
        Command::Remove { id, opacity, motion } => tx.remove(id, RemoveRec { opacity, motion, scale: 1.0, ..Default::default() }),
    }
}
pub fn append_track(tx: &mut Transaction, t: &Track) -> Result<()> {
    let keys: Vec<LoopKey> = t
        .keys
        .iter()
        .map(|k| LoopKey {
            offset: k.offset,
            value: k.value,
            x1: k.curve[0],
            y1: k.curve[1],
            x2: k.curve[2],
            y2: k.curve[3],
        })
        .collect();
    if t.loop_record {
        tx.loop_track(
            t.id,
            LoopRec {
                prop: t.prop,
                flags: t.flags,
                period: t.params.duration,
                ..Default::default()
            },
            &keys,
        )
    } else {
        tx.keyframes(
            t.id,
            KeyframesRec {
                prop: t.prop,
                flags: t.flags,
                period: t.params.duration,
                iterations: t.params.iterations,
                direction: t.params.direction,
                fill: t.params.fill,
                delay: t.params.delay,
                ..Default::default()
            },
            &keys,
        )
    }
}
