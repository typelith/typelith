//! A frame consists of an ordered operation stream and dense typed columns.
//! Topology lives entirely in four-word rows. Other rows select a column
//! and an index. No address, borrowed UI state or native object token crosses
//! the queue. Only the diagnostic API constructs the old trace words.
#![forbid(unsafe_code)]
use crate::wire::*;
use super::{Error, Result};

#[derive(Clone, Copy)]
struct Row {
    op: u32,
    id: u32,
    index: u32,
    before: u32,
}

/// UI transactions report removals when they are requested. Publishing must
/// first rescue surviving children. Keep removals before creates: a slot
/// reused after 256 generations has the same low word as its old owner.
#[derive(Default)]
pub(crate) struct Topology {
    pub start: usize,
    pub moved: Vec<u32>,
    pub handles: Vec<crate::segments::NodeHandle>,
}

macro_rules! columns {
    ($($simple:ident,)* ; $($name:ident($record:ty $(, $tail:ty)?),)*) => {
        pub(crate) enum FrameOp<'a> {
            $($simple(u32),)*
            Insert(u32, u32, u32),
            $($name($record $(, &'a [$tail])?),)*
        }

        impl FrameOp<'_> {
            pub(super) fn code(&self) -> u32 {
                match self {
                    $(Self::$simple(..) => Op::$simple,)*
                    Self::Insert(..) => Op::Insert,
                    $(Self::$name(..) => Op::$name,)*
                }
            }
            pub(crate) fn id(&self) -> u32 {
                match self {
                    $(Self::$simple(id) => *id,)*
                    Self::Insert(id, ..) => *id,
                    $(Self::$name(r, ..) => r.id,)*
                }
            }
        }

        #[derive(Default)]
        #[allow(non_snake_case)]
        pub(crate) struct FrameSeg {
            rows: Vec<Row>,
            pub(super) plans: Vec<Topology>,
            pub(crate) handles: Vec<crate::segments::NodeHandle>,
            pub(crate) values: Vec<crate::segments::ValueHandle>,
            bytes: usize,
            $($name: Vec<($record, $(Box<[$tail]>,)?)>,)*
        }

        impl FrameSeg {
            pub(super) fn push(&mut self, cmd: FrameOp<'_>) -> Result<()> {
                use FrameOp::*;
                let (op, id, index, before, size) = match cmd {
                    $($simple(id) => (Op::$simple, id, 0, 0, 8),)*
                    Insert(id, parent, before) => (Op::Insert, id, parent, before, 16),
                    $($name(r $(, tail_arg!($tail, tail))?) => {
                        let index = u32::try_from(self.$name.len()).map_err(|_| Error::RecordTooLarge)?;
                        let size = (size_of::<$record>() + 4 $(+ size_of_val(tail_arg!($tail, tail)))?).next_multiple_of(8);
                        self.$name.push((r, $(tail_arg!($tail, tail).into(),)?));
                        (Op::$name, r.id, index, 0, size)
                    })*
                };
                self.rows.push(Row { op, id, index, before });
                self.bytes += size;
                Ok(())
            }

            pub(crate) fn ops(&self) -> impl Iterator<Item = FrameOp<'_>> {
                use FrameOp::*;
                self.rows.iter().map(move |&Row { op, id, index, before }| match op {
                    $(Op::$simple => $simple(id),)*
                    Op::Insert => Insert(id, index, before),
                    $(Op::$name => {
                        let entry = &self.$name[index as usize];
                        $name(entry.0 $(, tail_arg!($tail, &entry.1))?)
                    })*
                    _ => unreachable!("private frame row"),
                })
            }

            pub(super) fn trace(&self) -> impl Iterator<Item = Vec<u32>> + '_ {
                self.rows.iter().map(|&Row { op, id, index, before }| {
                    let mut out = vec![op];
                    match op {
                        $(Op::$simple => out.push(id),)*
                        Op::Insert => out.extend([id, index, before]),
                        $(Op::$name => {
                            let entry = &self.$name[index as usize];
                            entry.0.trace(&mut out);
                            $(for item in tail_arg!($tail, &entry.1) { item.trace(&mut out); })?
                        })*
                        _ => unreachable!("private frame row"),
                    }
                    if out.len() % 2 != 0 { out.push(0); }
                    out[0] |= (out.len() as u32 / 2) << 16;
                    out
                })
            }

            pub(super) fn rewind(&mut self, mark: (usize, usize)) {
                for row in self.rows.drain(mark.0..).rev() {
                    match row.op {
                        $(Op::$name => { self.$name.pop(); })*
                        _ => {}
                    }
                }
                self.bytes = mark.1;
            }

            pub(super) fn append(&mut self, mut other: Self) {
                for mut plan in other.plans {
                    plan.start += self.rows.len();
                    self.plans.push(plan);
                }
                for row in &mut other.rows {
                    match row.op {
                        $(Op::$name => row.index += self.$name.len() as u32,)*
                        _ => {}
                    }
                }
                $(self.$name.append(&mut other.$name);)*
                self.rows.append(&mut other.rows);
                self.handles.append(&mut other.handles);
                self.values.append(&mut other.values);
                self.bytes += other.bytes;
            }
        }
    };
}

// Expand a binding only for a column with a variable-length payload.
macro_rules! tail_arg { ($ty:ty, $($arg:tt)*) => { $($arg)* }; }

columns! {
    Create, Detach, SetRoot, ReleasePath, ReleaseGradient, ReleaseImage, ValueStop, ValueRelease, ;
    Remove(RemoveRec),
    SetBox(BoxRec),
    SetPaint(PaintRec),
    SetGlyphs(GlyphsRec, Glyph),
    Animate(AnimateRec),
    Scrollable(ScrollRec),
    Sticky(StickyRec),
    UploadImage(UploadRec),
    BindGesture(GestureRec, f32),
    Loop(LoopRec, LoopKey),
    Anchor(AnchorRec),
    SetImage(ImageRec),
    UploadIcons(IconsRec),
    SetTextRun(TextRunRec, TextGlyph),
    ExitLease(ExitLeaseRec),
    Delay(DelayRec),
    AnimateColor(AnimColorRec),
    Keyframes(KeyframesRec, LoopKey),
    UploadFont(FontRec),
    ValueCreate(ValueRec),
    UploadProgram(ProgramRec),
    ValueDerive(DeriveRec, u32),
    ValueBuiltin(BuiltinRec),
    ValueSet(ValueRec),
    ValueAnimate(ValueAnimRec),
    ValueKeyframes(KeyframesRec, LoopKey),
    ValueBind(BindRec),
    GestureCtl(GestureCtlRec),
    ValueSubscribe(ValueRec),
    InlinePaint(InlinePaintRec, InlineShape),
    EditLayer(EditLayerRec, EditRect),
    UploadPath(PathRec),
    SetPath(SetPathRec, f32),
    UploadGradient(GradientRec, u32),
    SetClip(ClipRec),
}

impl FrameSeg {
    pub(super) fn plan(&mut self, mut plan: Topology) {
        self.handles.append(&mut plan.handles);
        if !plan.moved.is_empty() {
            self.plans.push(plan);
        }
    }
    pub(super) fn schedule(&mut self) -> Result<()> {
        let moves = self.plans.iter().map(|p| p.moved.len()).sum();
        self.rows.try_reserve(moves).map_err(|_| Error::RingFull)?;
        for plan in self.plans.drain(..).rev() {
            self.rows.splice(plan.start..plan.start, plan.moved.into_iter().map(|id| Row {
                op: Op::Detach, id, index: 0, before: 0,
            }));
        }
        Ok(())
    }
    pub(super) fn mark(&self) -> (usize, usize) {
        (self.rows.len(), self.bytes)
    }
    pub(super) fn cost(&self) -> usize {
        self.bytes + 16 + (self.handles.len() + self.values.len()) * 8 + self.plans.iter().map(|p| p.moved.len() * size_of::<Row>()).sum::<usize>()
    }
}
