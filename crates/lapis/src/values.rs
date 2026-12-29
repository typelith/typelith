//! The compositor's value table: MotionValue values, animations, the derivation graph and bindings.
//!
//! - Each row is one value ([`Slot`]); the low 24 bits of a value id `vid` are the slot (from 1), the high 8 bits the generation. The UI worker issues ids and reuses a slot only after the compositor
//!   has really freed it (the row of the presented value table is cleared).
//! - Derived nodes (program, SpringFollow, Velocity) are nodes of a dependency graph: inputs must exist and outputs must be new, so the graph is acyclic and creation order is topological order.
//!   Each frame evaluates in that order only those whose inputs changed this frame (dirty marks propagate along edges); resting values cost nothing.
//! - Writers: TS (set / animateTo / stop) or user input (scrolling and gestures: exclusive while held, the automatic phase after release can be interrupted).
//! - Each ValueAnimate / ValueKeyframes has exactly one ValueEnd (arrived, interrupted, rejected, released); the UI worker hands them to animateTo promises first in, first out.
//! - Scroll binding: a scroll container becomes a writer via user_begin / user_write / user_release; one wheel notch is an automatic phase of [`ValueTable::user_animate`],
//!   and momentum after release is written back by Comp::scroll_writers in step 4 via [`ValueTable::user_drive`].
//! - One frame (Comp::frame): 1 apply transactions → 2 input → 3 [`ValueTable::step_values`] (animations, keyframes, velocity) → 4 momentum of scroll writers → 5 [`ValueTable::evaluate`] (derivation graph) →
//!   6 bindings (compositor.rs writes the channels) → 7 node animation, draw, publish the presented value table and ValueChange ([`ValueTable::finish`]).
#![forbid(unsafe_code)]

use crate::anim::Chan;
use crate::compositor::{sample_keys, Track};
use crate::vm::Program;
use crate::wire::*;
use std::collections::HashMap;
use std::sync::Arc;

/// Slot flags
const LIVE: u32 = 1;
const COLOR: u32 = 2;
const SUBSCRIBED: u32 = 4;
/// TS still holds the handle (before ValueRelease)
const HANDLE: u32 = 8;
/// A TS animation (ValueAnimate / ValueKeyframes) is waiting to send ValueEnd
const PENDING: u32 = 16;
/// The derived program's output is NaN (the previous value is kept)
const FAULTED: u32 = 32;
/// ValueFault already sent
const FAULT_SENT: u32 = 64;
/// In the hot list (advanced each frame: animation, keyframes, written this frame, velocity not yet zero)
const HOT: u32 = 128;
/// In the touched list (compared and published this frame)
const TOUCHED: u32 = 256;
/// Written by TS this frame: velocity estimated from the frame difference (KEEP) or cleared
const SET: u32 = 512;
const SET_KEEP: u32 = 1024;
/// Read-only: derived program outputs and builtin operators
const DERIVED: u32 = 2048;
const SYSTEM: u32 = 4096;

/// Generation one is permanent. TRBL, then instantaneous keyboard overlap.
pub(crate) fn system_handles() -> [crate::segments::ValueHandle; 5] {
    [1, 2, 3, 4, 5].map(|slot| crate::segments::ValueHandle::new(slot, 1).unwrap())
}

/// Changes of this frame (checked when evaluating derived values)
const VAL: u8 = 1;
const VEL: u8 = 2;

/// Value events from the compositor to the UI worker (Comp puts them into the event queue unchanged)
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ValueEvent {
    pub kind: u32,
    pub id: u32,
    pub a: f64,
    pub b: f64,
}

/// Current writer
#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum Writer {
    #[default]
    None,
    Ts,
    /// User input (scroll container, gesture; source is the node). held: finger / button still down
    User { source: u32, held: bool },
}

#[derive(Default)]
struct Slot {
    vid: u32,
    flags: u32,
    dirty: u8,
    refs: u32,
    value: f64,
    velocity: f64,
    /// Value and velocity presented in the previous frame (change and frame-difference velocity are computed against it)
    frame_value: f64,
    frame_velocity: f64,
    /// Value (bits) of the last ValueChange sent
    sent: u64,
    /// Animation channel (anim.rs as is); for color values the channel is progress 0 → 1
    chan: Chan,
    /// Start and end of a color animation (interpolated in premultiplied OKLab, as AnimateColor)
    color: (u32, u32),
    /// Keyframes (replace semantics)
    keys: Option<Box<Track>>,
    /// Node owning a derived output (0 = writable value)
    node: u32,
    writer: Writer,
    /// Transaction number of the last write (epoch)
    seq: u32,
}

impl Slot {
    fn animating(&self) -> bool {
        self.chan.active() || self.keys.is_some()
    }
}

enum NodeKind {
    Program { id: u32, prog: Arc<Program> },
    Spring { chan: Chan, motion: Motion },
    Velocity,
}

struct Node {
    kind: NodeKind,
    inputs: Vec<u32>,
    /// Slots of outputs; 0 is a released output
    outputs: Vec<u32>,
    /// Live outputs (when all are released, the node is freed and drops its inputs)
    live: u32,
    /// Just created: evaluated on the first frame regardless
    fresh: bool,
}

/// One binding: (node, property) ← value. node is Comp's internal node number (an exiting node keeps following until really deleted)
#[derive(Clone, Copy, Debug)]
pub struct Bind {
    pub node: u32,
    pub prop: u32,
    pub slot: u32,
    /// New binding: written once this frame regardless
    pub fresh: bool,
}

/// One row of the presented value table (Comp::publish writes it into the shared region)
pub type Row = ValuePresented;

pub struct ValueTable {
    slots: Vec<Slot>,
    max: u32,
    nodes: Vec<Option<Node>>,
    free_nodes: Vec<u32>,
    /// Derived nodes in creation order (topological order)
    order: Vec<u32>,
    programs: HashMap<u32, (Arc<Program>, u32)>,
    /// Programs uploaded this frame and not yet referenced by a derived node (freed if still unused after the transaction)
    uploaded: Vec<u32>,
    pub binds: Vec<Bind>,
    hot: Vec<u32>,
    touched: Vec<u32>,
    /// Slots freed this frame (presented table rows cleared)
    freed: Vec<u32>,
    pub events: Vec<ValueEvent>,
    /// Milliseconds (keyframe times, as Comp::now)
    now: f64,
    /// Transaction number applied (low 32 bits)
    pub seq: u32,
    /// Derived nodes evaluated in the last frame and the time taken (LITH_UI_PERF / microbenchmark)
    pub evaluated: u32,
}

impl ValueTable {
    pub(crate) fn session(max: u32) -> Self {
        let mut table = Self::new(max);
        for h in system_handles() {
            table.alloc(h.raw() as u32, 0., SYSTEM).expect("reserved environment slot");
        }
        table
    }

    pub(crate) fn publish_environment(&mut self, safe: [f32; 4], keyboard: f32) {
        for (h, value) in system_handles().into_iter().zip(safe.into_iter().chain([keyboard])) {
            let s = h.slot() as usize;
            let slot = &mut self.slots[s];
            if slot.frame_value == value as f64 && slot.value == slot.frame_value { continue; }
            slot.value = value as f64;
            slot.chan.rest(slot.value);
            self.touch(s);
            self.mark(s);
        }
    }

    pub(crate) fn is_idle(&self) -> bool {
        self.hot.is_empty() && self.touched.is_empty() && self.events.is_empty()
    }

    pub fn new(max: u32) -> ValueTable {
        let mut slots = Vec::new();
        slots.resize_with(1, Slot::default);
        ValueTable {
            slots,
            max: max.max(1),
            nodes: vec![None],
            free_nodes: Vec::new(),
            order: Vec::new(),
            programs: HashMap::new(),
            uploaded: Vec::new(),
            binds: Vec::new(),
            hot: Vec::new(),
            touched: Vec::new(),
            freed: Vec::new(),
            events: Vec::new(),
            now: 0.0,
            seq: 0,
            evaluated: 0,
        }
    }

    /// Value id → slot (None when absent or the generation differs)
    pub fn slot_of(&self, vid: u32) -> Option<usize> {
        let s = (vid & 0xffffff) as usize;
        (s != 0 && s < self.slots.len() && self.slots[s].vid == vid && vid != 0).then_some(s)
    }

    pub fn value(&self, vid: u32) -> Option<f64> {
        self.slot_of(vid).map(|s| self.slots[s].value)
    }

    pub fn velocity(&self, vid: u32) -> Option<f64> {
        self.slot_of(vid).map(|s| self.slots[s].velocity)
    }

    pub fn writer(&self, vid: u32) -> Option<Writer> {
        self.slot_of(vid).map(|s| self.slots[s].writer)
    }

    pub fn live_count(&self) -> usize {
        self.slots.iter().filter(|s| s.flags & LIVE != 0).count()
    }

    pub fn program_count(&self) -> usize {
        self.programs.len()
    }

    fn emit(&mut self, kind: u32, id: u32, a: f64, b: f64) {
        self.events.push(ValueEvent { kind, id, a, b });
    }

    fn touch(&mut self, s: usize) {
        if self.slots[s].flags & TOUCHED == 0 {
            self.slots[s].flags |= TOUCHED;
            self.touched.push(s as u32);
        }
    }

    fn heat(&mut self, s: usize) {
        self.touch(s);
        if self.slots[s].flags & HOT == 0 {
            self.slots[s].flags |= HOT;
            self.hot.push(s as u32);
        }
    }

    /// New slot: the slot of vid must be empty (the UI worker reuses it only after the row is cleared)
    fn alloc(&mut self, vid: u32, value: f64, flags: u32) -> Option<usize> {
        let s = (vid & 0xffffff) as usize;
        if s == 0 || s as u32 >= self.max {
            return None;
        }
        if s >= self.slots.len() {
            self.slots.resize_with(s + 1, Slot::default);
        }
        if self.slots[s].flags & LIVE != 0 {
            return None;
        }
        let v = if value.is_nan() { 0.0 } else { value };
        // A previously freed slot may still be in this frame's hot / touched list: keep those two bits so the list gets no duplicate.
        let listed = self.slots[s].flags & (HOT | TOUCHED);
        self.slots[s] = Slot {
            vid,
            flags: LIVE | HANDLE | flags | listed,
            refs: 1,
            value: v,
            frame_value: f64::NAN,
            frame_velocity: 0.0,
            sent: f64::NAN.to_bits(),
            seq: self.seq,
            ..Default::default()
        };
        self.slots[s].chan.rest(v);
        self.touch(s);
        Some(s)
    }

    // ───────── Commands (in the transaction, in order) ─────────

    /// ValueCreate
    pub fn create(&mut self, vid: u32, flags: u32, value: f64) -> bool {
        let mut f = 0;
        if flags & ValueFlag::Color != 0 {
            f |= COLOR;
        }
        if flags & ValueFlag::Subscribed != 0 {
            f |= SUBSCRIBED;
        }
        self.alloc(vid, value, f).is_some()
    }

    pub fn subscribe(&mut self, vid: u32, on: bool) {
        if let Some(s) = self.slot_of(vid) {
            if on {
                self.slots[s].flags |= SUBSCRIBED;
                // Send the current value once on subscribing.
                self.slots[s].sent = f64::NAN.to_bits();
                self.touch(s);
            } else {
                self.slots[s].flags &= !SUBSCRIBED;
            }
        }
    }

    /// End of a TS animation (only for PENDING ones, keeping animateTo and ValueEnd one to one)
    fn end_pending(&mut self, s: usize, reason: u32) {
        if self.slots[s].flags & PENDING != 0 {
            self.slots[s].flags &= !PENDING;
            let (vid, v) = (self.slots[s].vid, self.slots[s].value);
            self.emit(CompositorEventKind::ValueEnd, vid, v, reason as f64);
        }
    }

    /// Stop the running animation (the channel stays at its current value)
    fn halt(&mut self, s: usize) {
        let slot = &mut self.slots[s];
        slot.keys = None;
        let v = slot.chan.value;
        if slot.chan.active() {
            slot.chan.rest(v);
        }
    }

    /// Before a TS write: rejected for read-only values and while the user holds; the automatic phase (or another TS animation) is interrupted
    fn ts_write(&mut self, s: usize) -> bool {
        let slot = &self.slots[s];
        if slot.flags & (DERIVED | SYSTEM) != 0 {
            return false;
        }
        if let Writer::User { held: true, .. } = slot.writer {
            return false;
        }
        self.end_pending(s, ValueEnd::Interrupted);
        self.halt(s);
        let seq = self.seq;
        let slot = &mut self.slots[s];
        slot.writer = Writer::Ts;
        slot.seq = seq;
        true
    }

    /// ValueSet: write and interrupt the animation (KeepVelocity: velocity estimated from the frame difference; else cleared)
    pub fn set(&mut self, vid: u32, value: f64, flags: u32) {
        let Some(s) = self.slot_of(vid) else { return };
        if value.is_nan() || !self.ts_write(s) {
            return;
        }
        let slot = &mut self.slots[s];
        let v = if slot.flags & COLOR != 0 { (value as u32) as f64 } else { value };
        slot.value = v;
        slot.chan.rest(v);
        slot.flags = (slot.flags & !SET_KEEP) | SET | if flags & ValueSetFlag::KeepVelocity != 0 { SET_KEEP } else { 0 };
        self.heat(s);
    }

    /// ValueAnimate: from the current value and velocity (HasFrom: jump to from first) to target
    pub fn animate(&mut self, r: &ValueAnimRec) {
        let vid = r.id;
        // NoEnd: the write that scrollTo / scrollIntoView becomes on a bound container; no animateTo waits, so no ValueEnd.
        let silent = r.flags & AnimFlag::NoEnd != 0;
        let Some(s) = self.slot_of(vid) else {
            if !silent {
                self.emit(CompositorEventKind::ValueEnd, vid, 0.0, ValueEnd::Released as f64);
            }
            return;
        };
        if !self.ts_write(s) {
            let v = self.slots[s].value;
            if !silent {
                self.emit(CompositorEventKind::ValueEnd, vid, v, ValueEnd::Rejected as f64);
            }
            return;
        }
        let m = r.motion;
        let delay = if r.delay > 0.0 { r.delay as f64 } else { 0.0 };
        let slot = &mut self.slots[s];
        if !silent {
            slot.flags |= PENDING;
        }
        if slot.flags & COLOR != 0 {
            // Color: the channel is progress 0 → 1 and the value interpolates in premultiplied OKLab (Decay is treated as None).
            let from = if r.flags & AnimFlag::HasFrom != 0 { r.from as u32 } else { slot.value as u32 };
            let to = r.target as u32;
            slot.color = (from, to);
            slot.value = from as f64;
            slot.chan.rest(0.0);
            let m = if m.kind == MotionKind::Decay { Motion::default() } else { m };
            slot.chan.start_after(1.0, &m, delay, 0.0);
            if !slot.chan.active() {
                slot.value = to as f64;
            }
        } else {
            if r.flags & AnimFlag::HasFrom != 0 {
                slot.chan.rest(r.from);
                slot.value = r.from;
                slot.velocity = 0.0;
            } else {
                // Continue from the current value and velocity (continuous velocity).
                slot.chan.value = slot.value;
                slot.chan.velocity = slot.velocity;
            }
            let v0 = if r.flags & AnimFlag::HasVelocity != 0 { r.velocity } else { 0.0 };
            if r.flags & AnimFlag::HasVelocity != 0 && m.kind == MotionKind::Decay {
                slot.chan.velocity = v0;
            }
            slot.chan.start_after(r.target, &m, delay, v0);
            slot.value = slot.chan.value;
        }
        if !self.slots[s].animating() {
            self.end_pending(s, ValueEnd::Done);
        }
        self.heat(s);
    }

    /// ValueKeyframes: replace semantics; during the delay the value stays, after the end it stays at the last frame
    pub fn keyframes(&mut self, r: &KeyframesRec, keys: &[LoopKey]) {
        let vid = r.id;
        let Some(s) = self.slot_of(vid) else {
            self.emit(CompositorEventKind::ValueEnd, vid, 0.0, ValueEnd::Released as f64);
            return;
        };
        let it = r.iterations as f64;
        if keys.is_empty() || r.period <= 0.0 || r.period.is_nan() || it < 0.0 || !it.is_finite() || self.slots[s].flags & COLOR != 0 || !self.ts_write(s) {
            let v = self.slots[s].value;
            self.emit(CompositorEventKind::ValueEnd, vid, v, ValueEnd::Rejected as f64);
            return;
        }
        let slot = &mut self.slots[s];
        slot.flags |= PENDING;
        slot.keys = Some(Box::new(Track {
            start: self.now,
            period: r.period as f64,
            flags: 0,
            keys: keys.to_vec(),
            iterations: it,
            delay: if r.delay > 0.0 && r.delay.is_finite() { r.delay as f64 } else { 0.0 },
            direction: if r.direction <= KeyDirection::AlternateReverse { r.direction } else { 0 },
            fill: KeyFill::Forwards,
            pending: it > 0.0,
        }));
        self.heat(s);
    }

    pub fn is_animating(&self, vid: u32) -> bool {
        self.slot_of(vid).is_some_and(|s| self.slots[s].animating())
    }

    /// ValueStop
    pub fn stop(&mut self, vid: u32) {
        let Some(s) = self.slot_of(vid) else { return };
        if self.slots[s].flags & (DERIVED | SYSTEM) != 0 {
            return;
        }
        self.end_pending(s, ValueEnd::Interrupted);
        self.halt(s);
        self.heat(s);
    }

    /// ValueRelease: drop the TS handle; a TS animation ends with Released
    pub fn release(&mut self, vid: u32) {
        let Some(s) = self.slot_of(vid) else { return };
        if self.slots[s].flags & (HANDLE | SYSTEM) != HANDLE {
            return;
        }
        self.slots[s].flags &= !(HANDLE | SUBSCRIBED);
        if self.slots[s].flags & PENDING != 0 {
            self.end_pending(s, ValueEnd::Released);
            self.halt(s);
        }
        self.unref(s);
    }

    fn unref(&mut self, s: usize) {
        let mut work = vec![s];
        while let Some(s) = work.pop() {
            let slot = &mut self.slots[s];
            slot.refs = slot.refs.saturating_sub(1);
            if slot.refs != 0 {
                continue;
            }
            // Free the slot (hot / touched bits stay, see alloc).
            let node = slot.node;
            let listed = slot.flags & (HOT | TOUCHED);
            *slot = Slot { flags: listed, ..Slot::default() };
            self.freed.push(s as u32);
            if node == 0 {
                continue;
            }
            let n = node as usize;
            let Some(nd) = self.nodes[n].as_mut() else { continue };
            // The slot may soon hold another value: this program no longer has an output there.
            if let Some(o) = nd.outputs.iter_mut().find(|o| **o == s as u32) { *o = 0; }
            nd.live = nd.live.saturating_sub(1);
            if nd.live != 0 {
                continue;
            }
            let nd = self.nodes[n].take().unwrap();
            self.order.retain(|&i| i != node);
            self.free_nodes.push(node);
            if let NodeKind::Program { id, .. } = nd.kind {
                if let Some(p) = self.programs.get_mut(&id) {
                    p.1 = p.1.saturating_sub(1);
                    if p.1 == 0 {
                        self.programs.remove(&id);
                    }
                }
            }
            work.extend(nd.inputs.iter().map(|&i| i as usize));
        }
    }

    /// UploadProgram (already validated): register it; freed if no derived node uses it once the transaction is applied
    pub fn upload(&mut self, id: u32, prog: Program) {
        if id == 0 || self.programs.contains_key(&id) {
            return;
        }
        self.programs.insert(id, (Arc::new(prog), 0));
        self.uploaded.push(id);
    }

    /// Transaction applied
    pub fn applied(&mut self) {
        for id in std::mem::take(&mut self.uploaded) {
            if self.programs.get(&id).is_some_and(|p| p.1 == 0) {
                self.programs.remove(&id);
            }
        }
    }

    /// Inputs must all be alive and outputs all new slots, so the graph cannot cycle. Otherwise the whole entry is dropped
    fn check_graph(&self, inputs: &[u32], outputs: &[u32]) -> bool {
        inputs.iter().all(|&v| self.slot_of(v).is_some())
            && outputs.iter().all(|&v| {
                let s = (v & 0xffffff) as usize;
                s != 0 && (s as u32) < self.max && (s >= self.slots.len() || self.slots[s].flags & LIVE == 0)
            })
            && outputs.iter().enumerate().all(|(i, a)| outputs[..i].iter().all(|b| (a & 0xffffff) != (b & 0xffffff)))
    }

    fn add_node(&mut self, kind: NodeKind, inputs: &[u32], outputs: &[u32]) -> bool {
        if !self.check_graph(inputs, outputs) {
            return false;
        }
        let n = self.free_nodes.pop().unwrap_or_else(|| {
            self.nodes.push(None);
            (self.nodes.len() - 1) as u32
        });
        let mut ins = Vec::with_capacity(inputs.len());
        for &v in inputs {
            let s = self.slot_of(v).unwrap();
            self.slots[s].refs += 1;
            ins.push(s as u32);
        }
        let mut outs = Vec::with_capacity(outputs.len());
        for &v in outputs {
            let s = self.alloc(v, 0.0, DERIVED).unwrap();
            self.slots[s].node = n;
            outs.push(s as u32);
        }
        self.nodes[n as usize] = Some(Node { kind, inputs: ins, outputs: outs, live: outputs.len() as u32, fresh: true });
        self.order.push(n);
        true
    }

    /// ValueDerive: ids are nIn inputs then nOut outputs. Dropped when the program is absent (rejected), counts differ or it would cycle
    pub fn derive(&mut self, prog: u32, n_in: u32, n_out: u32, ids: &[u32]) -> bool {
        let Some((p, _)) = self.programs.get(&prog) else { return false };
        let p = p.clone();
        if p.n_in as u32 != n_in || p.n_out as u32 != n_out || ids.len() != (n_in + n_out) as usize {
            return false;
        }
        let (inputs, outputs) = ids.split_at(n_in as usize);
        if !self.add_node(NodeKind::Program { id: prog, prog: p }, inputs, outputs) {
            return false;
        }
        self.programs.get_mut(&prog).unwrap().1 += 1;
        true
    }

    /// ValueBuiltin
    pub fn builtin(&mut self, r: &BuiltinRec) -> bool {
        let kind = match r.kind {
            BuiltinOp::SpringFollow => NodeKind::Spring {
                chan: Chan::default(),
                motion: Motion { kind: MotionKind::Spring, duration: 0.0, p0: r.p0, p1: r.p1, p2: r.p2, p3: 0.0 },
            },
            BuiltinOp::Velocity => NodeKind::Velocity,
            _ => return false,
        };
        self.add_node(kind, &[r.source], &[r.id])
    }

    // ───────── Bindings ─────────

    /// ValueBind (node is Comp's resolved internal node number; vid = 0 unbinds). One value per channel; a later one replaces the earlier
    pub fn bind(&mut self, node: u32, prop: u32, vid: u32) {
        if let Some(i) = self.binds.iter().position(|b| b.node == node && b.prop == prop) {
            let b = self.binds.swap_remove(i);
            self.unref(b.slot as usize);
        }
        if vid == 0 {
            return;
        }
        // That color properties get color values (MotionValue<Color>, color transform) is guaranteed by UI worker types; derived color values lack the COLOR bit and are not checked here.
        let Some(s) = self.slot_of(vid) else { return };
        self.slots[s].refs += 1;
        self.binds.push(Bind { node, prop, slot: s as u32, fresh: true });
    }

    /// A node is really deleted (after exit or immediately): remove all its bindings
    pub fn unbind_node(&mut self, node: u32) {
        let mut i = 0;
        while i < self.binds.len() {
            if self.binds[i].node == node {
                let b = self.binds.swap_remove(i);
                self.unref(b.slot as usize);
            } else {
                i += 1;
            }
        }
    }

    /// Whether the binding is to be written this frame (value changed or binding new); read the value
    #[inline]
    pub fn bound(&self, b: &Bind) -> (f64, bool) {
        let s = &self.slots[b.slot as usize];
        (s.value, b.fresh || s.dirty & VAL != 0)
    }

    // ───────── User writers (scroll containers, gestures) ─────────

    /// User input begins (press, wheel Begin): become the writer, interrupting a TS animation (User) and the automatic phase; refused while another user writer holds (first wins)
    pub fn user_begin(&mut self, vid: u32, source: u32) -> bool {
        let Some(s) = self.slot_of(vid) else { return false };
        if self.slots[s].flags & (DERIVED | SYSTEM) != 0 {
            return false;
        }
        if let Writer::User { source: other, held: true } = self.slots[s].writer {
            if other != source {
                return false;
            }
        }
        self.end_pending(s, ValueEnd::User);
        self.halt(s);
        let seq = self.seq;
        let slot = &mut self.slots[s];
        slot.writer = Writer::User { source, held: true };
        slot.seq = seq;
        true
    }

    /// A user writer writes (while held and in the automatic phase)
    pub fn user_write(&mut self, vid: u32, source: u32, value: f64) -> bool {
        let Some(s) = self.slot_of(vid) else { return false };
        if !matches!(self.slots[s].writer, Writer::User { source: w, .. } if w == source) || value.is_nan() {
            return false;
        }
        let slot = &mut self.slots[s];
        slot.value = value;
        slot.chan.rest(value);
        slot.flags |= SET | SET_KEEP;
        self.heat(s);
        true
    }

    /// The user releases: automatic phase (momentum, rebound; any new write interrupts it)
    pub fn user_release(&mut self, vid: u32, source: u32) {
        if let Some(s) = self.slot_of(vid) {
            if let Writer::User { source: w, held } = &mut self.slots[s].writer {
                if *w == source {
                    *held = false;
                }
            }
        }
    }

    /// One animation of the automatic phase (a mouse wheel notch, a curve to target): only the user writer may start it; from the current value with zero velocity (consecutive
    /// small retargets must not carry velocity, or the correction term diverges). Advanced in step 3 (step_values) so derived values and readers see it in the same frame; no ValueEnd
    pub fn user_animate(&mut self, vid: u32, source: u32, target: f64, m: &Motion) -> bool {
        let Some(s) = self.slot_of(vid) else { return false };
        if !matches!(self.slots[s].writer, Writer::User { source: w, .. } if w == source) || target.is_nan() || self.slots[s].flags & COLOR != 0 {
            return false;
        }
        let slot = &mut self.slots[s];
        slot.keys = None;
        let v = slot.value;
        slot.chan.rest(v);
        slot.chan.start(target, m);
        self.heat(s);
        true
    }

    /// Where the writer's automatic phase is heading (consecutive wheel notches continue from the previous target): None when not this writer or not moving
    pub fn user_target(&self, vid: u32, source: u32) -> Option<f64> {
        let s = self.slot_of(vid)?;
        let slot = &self.slots[s];
        (matches!(slot.writer, Writer::User { source: w, .. } if w == source) && slot.chan.active()).then_some(slot.chan.target)
    }

    /// Step 4: after a writing scroll container advances its momentum it writes the offset back (after step_values, before evaluate). Value and velocity are written directly and marked changed this frame,
    /// so derived values and bindings see it in the same frame
    pub fn user_drive(&mut self, vid: u32, source: u32, value: f64, velocity: f64) -> bool {
        let Some(s) = self.slot_of(vid) else { return false };
        if !matches!(self.slots[s].writer, Writer::User { source: w, .. } if w == source) || value.is_nan() {
            return false;
        }
        let slot = &mut self.slots[s];
        slot.value = value;
        slot.velocity = velocity;
        slot.chan.rest(value);
        self.touch(s);
        self.mark(s);
        true
    }

    /// Automatic phase after a gesture release (rebound, momentum, snapping). Only the user writer may start it; from the current value with initial velocity v0 by m (a spring goes to target;
    /// Decay ignores target and p1 / p2 are the range). Advanced in step 3 and interrupted by any new write (TS, another press); no ValueEnd (as user_animate)
    pub fn user_glide(&mut self, vid: u32, source: u32, target: f64, m: &Motion, v0: f64) -> bool {
        let Some(s) = self.slot_of(vid) else { return false };
        if !matches!(self.slots[s].writer, Writer::User { source: w, .. } if w == source) || target.is_nan() || !v0.is_finite() || self.slots[s].flags & COLOR != 0 {
            return false;
        }
        let slot = &mut self.slots[s];
        slot.keys = None;
        let v = slot.value;
        slot.chan.rest(v);
        slot.chan.velocity = v0;
        slot.chan.start(target, m);
        slot.velocity = slot.chan.velocity;
        self.heat(s);
        true
    }

    /// A gesture binding references a value (as ValueBind: after TS releases it the slot stays while bound). false when the value does not exist
    pub fn retain(&mut self, vid: u32) -> bool {
        let Some(s) = self.slot_of(vid) else { return false };
        self.slots[s].refs += 1;
        true
    }

    /// Drop a retain reference (no-op when the id does not match)
    pub fn unretain(&mut self, vid: u32) {
        if let Some(s) = self.slot_of(vid) {
            self.unref(s);
        }
    }

    /// Current writer of the slot recorded in a binding
    #[inline]
    pub fn writer_of_slot(&self, slot: u32) -> Writer {
        self.slots.get(slot as usize).map_or(Writer::None, |s| s.writer)
    }

    /// Slot recorded in a binding → value id (0 when the slot was freed)
    pub fn vid_of_slot(&self, slot: u32) -> u32 {
        self.slots.get(slot as usize).filter(|s| s.flags & LIVE != 0).map_or(0, |s| s.vid)
    }

    /// Value id bound to channel prop of node (0 when unbound)
    pub fn bound_vid(&self, node: u32, prop: u32) -> u32 {
        self.binds.iter().find(|b| b.node == node && b.prop == prop).map_or(0, |b| self.vid_of_slot(b.slot))
    }

    // ───────── One frame ─────────

    /// Step 3: advance animations and keyframes of writable values, estimate velocity. now in ms, dt in seconds
    pub fn step_values(&mut self, now: f64, dt: f64) {
        self.now = now;
        let hot = std::mem::take(&mut self.hot);
        let mut keep = Vec::with_capacity(hot.len());
        for &si in &hot {
            let s = si as usize;
            let slot = &mut self.slots[s];
            if slot.flags & LIVE == 0 {
                slot.flags &= !HOT;
                continue;
            }
            let mut ended = false;
            if let Some(t) = slot.keys.as_ref() {
                if let Some(u) = t.progress(now) {
                    slot.value = sample_keys(&t.keys, u).into();
                }
                ended = t.ended(now);
                slot.velocity = if dt > 0.0 && slot.frame_value.is_finite() { (slot.value - slot.frame_value) / dt } else { 0.0 };
                if ended {
                    slot.keys = None;
                    slot.velocity = 0.0;
                    let v = slot.value;
                    slot.chan.rest(v);
                }
            } else if slot.chan.active() {
                ended = slot.chan.step(dt);
                if slot.flags & COLOR != 0 {
                    let (a, b) = slot.color;
                    slot.value = if ended { b as f64 } else { crate::color::mix(a, b, slot.chan.value) as f64 };
                    slot.velocity = 0.0;
                } else {
                    slot.value = slot.chan.value;
                    slot.velocity = slot.chan.velocity;
                }
            } else if slot.flags & SET != 0 {
                slot.velocity = if slot.flags & SET_KEEP != 0 && dt > 0.0 && slot.frame_value.is_finite() && slot.flags & COLOR == 0 {
                    (slot.value - slot.frame_value) / dt
                } else {
                    0.0
                };
            } else {
                slot.velocity = 0.0;
            }
            slot.flags &= !(SET | SET_KEEP);
            let still = !slot.animating() && slot.velocity == 0.0;
            if ended {
                self.end_pending(s, ValueEnd::Done);
            }
            self.touch(s);
            self.mark(s);
            if still {
                self.slots[s].flags &= !HOT;
            } else {
                keep.push(si);
            }
        }
        self.hot = keep;
    }

    /// Change bits of this frame (against the value presented last frame)
    fn mark(&mut self, s: usize) {
        let slot = &mut self.slots[s];
        let mut d = 0;
        if slot.value.to_bits() != slot.frame_value.to_bits() {
            d |= VAL;
        }
        if slot.velocity.to_bits() != slot.frame_velocity.to_bits() {
            d |= VEL;
        }
        slot.dirty |= d;
    }

    /// Step 5: evaluate derived values in topological order (only those whose inputs changed). dt in seconds
    pub fn evaluate(&mut self, dt: f64) {
        let mut count = 0;
        let mut inputs = [0.0f64; 16];
        let mut out = [0.0f64; 8];
        let mut regs = [0.0f64; 128];
        for k in 0..self.order.len() {
            let n = self.order[k] as usize;
            let Some(nd) = self.nodes[n].as_mut() else { continue };
            let fresh = nd.fresh;
            nd.fresh = false;
            match &mut nd.kind {
                NodeKind::Program { prog, .. } => {
                    let need = fresh || nd.inputs.iter().any(|&i| self.slots[i as usize].dirty & VAL != 0);
                    if !need {
                        // Not recomputed: velocity is zero.
                        for &o in nd.outputs.iter().filter(|&&o| o != 0) {
                            let slot = &mut self.slots[o as usize];
                            if slot.velocity != 0.0 {
                                slot.velocity = 0.0;
                                slot.dirty |= VEL;
                                if slot.flags & TOUCHED == 0 {
                                    slot.flags |= TOUCHED;
                                    self.touched.push(o);
                                }
                            }
                        }
                        continue;
                    }
                    count += 1;
                    for (j, &i) in nd.inputs.iter().enumerate() {
                        inputs[j] = self.slots[i as usize].value;
                    }
                    let fault = prog.run_in(&mut regs, &inputs, &mut out);
                    for (j, &o) in nd.outputs.iter().enumerate().filter(|&(_, &o)| o != 0) {
                        let slot = &mut self.slots[o as usize];
                        let v = out[j];
                        if v.is_nan() {
                            slot.flags |= FAULTED;
                            if slot.flags & FAULT_SENT == 0 {
                                slot.flags |= FAULT_SENT;
                                let at = fault.unwrap_or(0) as f64;
                                self.events.push(ValueEvent { kind: CompositorEventKind::ValueFault, id: slot.vid, a: at, b: 0.0 });
                            }
                            continue;
                        }
                        slot.flags &= !FAULTED;
                        slot.velocity = if dt > 0.0 && slot.frame_value.is_finite() { (v - slot.frame_value) / dt } else { 0.0 };
                        slot.value = v;
                    }
                }
                NodeKind::Spring { chan, motion } => {
                    let src = &self.slots[nd.inputs[0] as usize];
                    let target = src.value;
                    if fresh {
                        chan.rest(target);
                    } else if src.dirty & VAL != 0 && target != chan.target {
                        chan.start(target, motion);
                    }
                    if !fresh && !chan.active() && src.dirty & VAL == 0 {
                        let o = nd.outputs[0];
                        let slot = &mut self.slots[o as usize];
                        if slot.velocity != 0.0 {
                            slot.velocity = 0.0;
                            slot.dirty |= VEL;
                            if slot.flags & TOUCHED == 0 {
                                slot.flags |= TOUCHED;
                                self.touched.push(o);
                            }
                        }
                        continue;
                    }
                    count += 1;
                    if chan.active() {
                        chan.step(dt);
                    }
                    let slot = &mut self.slots[nd.outputs[0] as usize];
                    slot.value = chan.value;
                    slot.velocity = chan.velocity;
                }
                NodeKind::Velocity => {
                    let src = &self.slots[nd.inputs[0] as usize];
                    if !fresh && src.dirty == 0 {
                        continue;
                    }
                    count += 1;
                    let v = src.velocity;
                    self.slots[nd.outputs[0] as usize].value = v;
                }
            }
            let outs = std::mem::take(&mut self.nodes[n].as_mut().unwrap().outputs);
            for &o in outs.iter().filter(|&&o| o != 0) {
                self.touch(o as usize);
                self.mark(o as usize);
            }
            self.nodes[n].as_mut().unwrap().outputs = outs;
        }
        self.evaluated = count;
    }

    /// Step 7: rows to publish this frame (freed slots are zero rows) and ValueChange; then clear this frame's marks. seq is the transaction number applied
    pub fn finish(&mut self, mut row: impl FnMut(u32, &Row)) {
        for s in std::mem::take(&mut self.freed) {
            row(s, &Row { seq: self.seq, ..Default::default() });
        }
        for b in self.binds.iter_mut() {
            b.fresh = false;
        }
        let touched = std::mem::take(&mut self.touched);
        for &si in &touched {
            let s = si as usize;
            let slot = &mut self.slots[s];
            slot.flags &= !TOUCHED;
            if slot.flags & LIVE == 0 {
                continue;
            }
            let mut flags = ValuePresent::Live;
            if slot.animating() || slot.flags & PENDING != 0 {
                flags |= ValuePresent::Animating;
            }
            if slot.flags & FAULTED != 0 {
                flags |= ValuePresent::Faulted;
            }
            if slot.flags & (DERIVED | SYSTEM) != 0 {
                flags |= ValuePresent::Derived;
            }
            row(s as u32, &Row { vid: slot.vid, flags, seq: self.seq, reserved: 0, value: slot.value, velocity: slot.velocity });
            if slot.flags & SUBSCRIBED != 0 && slot.value.to_bits() != slot.sent {
                slot.sent = slot.value.to_bits();
                let e = ValueEvent { kind: CompositorEventKind::ValueChange, id: slot.vid, a: slot.value, b: slot.velocity };
                self.events.push(e);
            }
            slot.frame_value = slot.value;
            slot.frame_velocity = slot.velocity;
            slot.dirty = 0;
        }
        // Keep the list capacity for the next frame.
        let mut touched = touched;
        touched.clear();
        self.touched = touched;
    }
}

#[cfg(test)]
#[path = "values_tests.rs"]
mod tests;

// Kept at the end of the file so that the plain build's line numbers do not move (tools/inspector/inspect-zero.sh).
impl ValueTable {
    /// A finite value animation or keyframe track is running (an infinite `Loop` is not motion).
    pub(crate) fn finite_motion(&self) -> bool {
        self.hot.iter().any(|&si| {
            let s = &self.slots[si as usize];
            s.flags & LIVE != 0 && (s.chan.active() || s.keys.as_ref().is_some_and(|t| t.iterations > 0.0 && !t.ended(self.now)))
        })
    }
}
