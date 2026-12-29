//! Only the UI worker reads UiCommitSeg or publishes EventSeg. Neither driver
//! retains a borrowed view into shared storage. Offset 0 is the kernel SPSC
//! state, offset 64 is the start of the little-endian SegWire payload.
use super::{AnimTicket, HandlePool, NodeHandle};
use crate::ui::environment::valid_style;
use crate::ui::tree::{Ui, K_ICON, K_IMAGE, K_MARKER, K_PATH, K_TEXT};
use crate::wire::{Event, CompositorEventKind};
use lith::{Result, SharedBytes};
use super::protocol::{EditKind, EditCommand, EditEvents, OpenKind, UiEventFlags, OperationKind, SemanticsKind, UiCommit, UiEvent, UiEvents};
use lith_core::sab::{schema::Channel, Handle, Row};
use std::collections::{HashMap, VecDeque};

const UI_COMMIT: Channel = UiCommit::SCHEMA;
const UI_EVENTS: Channel = UiEvents::SCHEMA;
const BAD: &str = "lapis: invalid UiCommitSeg";
const BUDGET: usize = 64 * 1024 * 1024;

#[cfg(test)]
fn put(out: &mut [u8], off: usize, words: &[u32]) {
    for (i, v) in words.iter().enumerate() {
        out[off + 4*i..off + 4*i + 4].copy_from_slice(&v.to_le_bytes());
    }
}

// WTF-8 preserves isolated UTF-16 surrogates. Validate the scalar runs with
// std instead of accepting overlong encodings and arbitrary continuation bytes.
fn text(mut bytes: &[u8]) -> Result<Vec<u16>> {
    let mut units = Vec::new();
    while !bytes.is_empty() {
        match std::str::from_utf8(bytes) {
            Ok(s) => { units.extend(s.encode_utf16()); break; }
            Err(e) => {
                let (prefix, tail) = bytes.split_at(e.valid_up_to());
                units.extend(std::str::from_utf8(prefix).unwrap().encode_utf16());
                let [0xed, hi @ 0xa0..=0xbf, lo @ 0x80..=0xbf, rest @ ..] = tail else {
                    return Err(BAD.into());
                };
                units.push(0xd000 | (u16::from(*hi & 63) << 6) | u16::from(*lo & 63));
                bytes = rest;
            }
        }
    }
    Ok(units)
}

/// The strings of a transaction, a string cut at the end of a chunk joined. Each is taken once.
fn strings(chunks: &[UiCommit]) -> Result<Vec<Option<Vec<u16>>>> {
    let mut all: Vec<Option<Vec<u16>>> = Vec::new();
    let mut open = false;
    for chunk in chunks {
        let n = chunk.strings.len();
        if chunk.open > 1 || n == 0 && (open || chunk.open == 1) { return Err(BAD.into()); }
        for i in 0..n {
            let units = text(chunk.strings.item(i).ok_or(BAD)?)?;
            match all.last_mut() {
                Some(Some(cut)) if open && i == 0 => cut.extend(units),
                _ => all.push(Some(units)),
            }
        }
        open = chunk.open == 1;
    }
    if open { Err(BAD.into()) } else { Ok(all) }
}

enum Mutation {
    Insert(i64, i64, i64),
    Mask(i64, u32),
    Text(i64, Vec<u16>),
    Style(i64, u32, u32, f64),
}

/// Hold only private decoded snapshots across chunk boundaries. A failure abandons
/// the entire transaction. Resolution happens at the final barrier, so an
/// intervening delete/reuse invalidates even the first chunk's handles.
pub struct UiCommitSeg {
    block: SharedBytes,
    pending: Vec<UiCommit>,
    active: Option<u32>,
}

impl UiCommitSeg {
    pub fn new(payload: usize) -> Result<Self> {
        if !(UI_COMMIT.header_bytes() + 8..=BUDGET).contains(&payload) { return Err(BAD.into()); }
        Ok(Self { block: SharedBytes::new(64 + payload)?, pending: Vec::new(), active: None })
    }
    pub fn buffer(&self) -> SharedBytes { self.block.clone() }

    #[cfg(test)]
    fn flush_chunk(&mut self, ui: &mut Ui, tx: u32, index: u32, last: bool) -> Result<()> {
        self.receive(ui, tx, index, last)?.apply(ui);
        Ok(())
    }

    pub(crate) fn receive(&mut self, ui: &Ui, tx: u32, index: u32, last: bool) -> Result<Changes> {
        let len = self.block.len() - 64;
        let mut head = [0; 8];
        self.block.read_snapshot(64, &mut head)?;
        let [magic, version] = [0, 4].map(|at| u32::from_le_bytes(head[at..at + 4].try_into().unwrap()));
        let packet = self.block.snapshot_segment_scrubbed(0, len, UI_COMMIT.magic_word(), UI_COMMIT.version(), &UI_COMMIT.kinds());
        let chunk = packet.ok().and_then(|b| UiCommit::decode(&b).ok()).filter(|c| {
            c.transaction == tx && c.chunk == index && c.last == u32::from(last)
                && self.pending.len() == index as usize && self.active.is_none_or(|id| id == tx)
                && self.pending.len() < BUDGET / len
        });
        let Some(chunk) = chunk else {
            self.pending.clear();
            self.active = None;
            if magic == UI_COMMIT.magic_word() && version != UI_COMMIT.version() {
                return Err(format!("lapis: the program speaks UiCommit {version:08x} and its compositor {:08x}: they are from different builds", UI_COMMIT.version()).into());
            }
            return Err(BAD.into());
        };
        self.pending.push(chunk);
        if !last {
            self.active = Some(tx);
            return Ok(Changes::default());
        }
        self.active = None;
        let mut changes = Changes::default();
        let mut moved = HashMap::new();
        let chunks = std::mem::take(&mut self.pending);
        let mut strings = strings(&chunks)?;
        for chunk in &chunks {
            decode(chunk, ui, &mut strings, &mut changes, &mut moved)?;
        }
        if changes.filter_node.is_some() { return Err(BAD.into()); }
        Ok(changes)
    }
}

use super::semantics::role_of;
use crate::ui::semantics::Record;
use crate::ui::style::Palette;
use lapis_edit::filter::{Charset, Filter, FilterSet};

#[derive(Default)]
pub(crate) struct Changes {
    ops: Vec<Mutation>,
    pub(crate) commands: Vec<(EditKind, EditCommand, String, Vec<u16>)>,
    pub(crate) semantics: Option<(bool, i64, i64)>,
    pub(crate) records: Vec<Record>,
    pub(crate) removed: Vec<i64>,
    pub(crate) traits: Option<(i64, Vec<(String, String)>)>,
    filter_node: Option<i64>,
    filters: Vec<Filter>,
    pub(crate) edit: Option<(i64, u32, FilterSet)>,
    leases: Vec<(i64, u32, bool)>,
    palettes: Vec<(i64, Option<Palette>)>,
}

impl Changes {
    pub(crate) fn apply(&mut self, ui: &mut Ui) {
        for op in self.ops.drain(..) {
            match op {
                Mutation::Insert(p, c, b) => ui.insert(p, c, b),
                Mutation::Mask(h, mask) => ui.set_event_mask(h, mask),
                Mutation::Text(h, units) => ui.set_text(h, units),
                Mutation::Style(h, prop, mode, v) => ui.set_style_value(h, prop, mode, v),
            }
        }
        for (h, ticket, pop) in self.leases.drain(..) { ui.set_exit_lease(h, ticket, pop); }
        for (h, palette) in self.palettes.drain(..) { ui.set_palette(h, palette); }
    }
}

fn decode(commit: &UiCommit, ui: &Ui, strings: &mut [Option<Vec<u16>>], changes: &mut Changes, moved: &mut HashMap<i64, i64>) -> Result<()> {
    let mut handles = Vec::with_capacity(commit.handles.len());
    for reference in &commit.handles {
        let handle = NodeHandle::new(reference.node.slot, reference.node.generation).ok_or(BAD)?;
        handles.push(ui.resolve(handle).ok_or(BAD)?);
    }
    let lookup = |idx: u32| handles.get(idx as usize).copied().ok_or(BAD);
    // Markers are valid only as an inserted child or its before reference.
    let target = |idx| lookup(idx).and_then(|h| (ui.kind(h) != K_MARKER).then_some(h).ok_or(BAD));
    let live = |value: f64| {
        let h = NodeHandle::from_number(value).and_then(|h| ui.resolve(h)).ok_or(BAD)?;
        if ui.kind(h) == K_MARKER { Err(BAD) } else { Ok(h) }
    };
    let mut string = |id: u32| strings.get_mut(id as usize).and_then(Option::take).ok_or(BAD);
    let lossy = |units: Vec<u16>| String::from_utf16_lossy(&units);
    for lease in &commit.exit_leases {
        if lease.pop > 1 { return Err(BAD.into()); }
        changes.leases.push((target(lease.node)?, lease.ticket, lease.pop == 1));
    }
    for palette in &commit.palettes {
        let (at, n) = (palette.offset as usize, palette.count as usize);
        let entries = commit.palette_values.get(at..at.checked_add(n).ok_or(BAD)?).ok_or(BAD)?;
        changes.palettes.push((target(palette.node)?, if n == 0 { None } else { Some(Palette::decode(entries).map_err(|_| BAD)?) }));
    }
    for row in &commit.semantics {
        let (kind, aux, value) = (SemanticsKind::from_u32(row.kind).ok_or(BAD)?, row.auxiliary, row.value);
        let Some((_, _, focus)) = &mut changes.semantics else {
            if kind != SemanticsKind::Begin || aux > 1 { return Err(BAD.into()); }
            changes.semantics = Some((aux == 1, live(value)?, 0));
            continue;
        };
        match kind {
            SemanticsKind::Focus => *focus = live(value)?,
            // Removed nodes can no longer be resolved in Ui.
            SemanticsKind::Removed => changes.removed.push(NodeHandle::from_number(value).ok_or(BAD)?.raw() as i64),
            SemanticsKind::Record => {
                let role = role_of(&lossy(string(aux)?)).ok_or(BAD)?;
                changes.records.push(Record { id: live(value)?, role, ..Default::default() });
            }
            _ => {
                let record = changes.records.last_mut().ok_or(BAD)?;
                record.set(kind, value, || string(aux).ok().map(lossy)).ok_or(BAD)?;
            }
        }
    }
    for row in &commit.edit_commands {
        let kind = EditKind::from_u32(row.kind).ok_or(BAD)?;
        if kind != EditKind::Tick && (row.target < 0. || row.target > 9007199254740991. || row.target.fract() != 0.) {
            return Err(BAD.into());
        }
        if kind == EditKind::Open && OpenKind::from_u32(row.flags).is_none() { return Err(BAD.into()); }
        if kind == EditKind::Attach {
            use crate::ui::tree::{K_INPUT, K_TEXT, K_TEXTAREA};
            let (node, leaf) = (row.target as i64, row.anchor as i64);
            let expected = match row.flags { 0 => K_INPUT, 1 => K_TEXTAREA, _ => return Err(BAD.into()) };
            if !ui.valid(node) || ui.kind(node) != expected || row.anchor != leaf as f64
                || !ui.valid(leaf) || ui.kind(leaf) != K_TEXT {
                return Err(BAD.into());
            }
        }
        if !matches!(kind, EditKind::FilterRules | EditKind::Filter | EditKind::KeyboardTraits | EditKind::Attribute) {
            let mut read = |id| if id == u32::MAX { Ok(vec![]) } else { string(id) };
            let key = lossy(read(row.key)?);
            let value = read(row.value)?;
            changes.commands.push((kind, *row, key, value));
            continue;
        }
        let node = live(row.target)?;
        let flags = row.flags;
        if changes.edit.is_some() || changes.filter_node.is_some_and(|id| id != node) {
            return Err(BAD.into());
        }
        if kind == EditKind::KeyboardTraits && changes.traits.is_none() && changes.filter_node.is_none()
            && row.key == 0 && row.value == 0 {
            changes.traits = Some((node, Vec::new()));
            continue;
        }
        if let Some((target, pairs)) = &mut changes.traits {
            if kind != EditKind::Attribute || *target != node { return Err(BAD.into()); }
            let name = lossy(string(row.key)?);
            if name.is_empty() { return Err(BAD.into()); }
            pairs.push((name, lossy(string(row.value)?)));
            continue;
        }
        let max = row.value;
        if kind == EditKind::Filter {
            let units = string(row.key)?;
            if units.is_empty() || max != 0 { return Err(BAD.into()); }
            changes.filter_node = Some(node);
            changes.filters.push(FilterSet::parse_rule(&lossy(units))?);
            continue;
        }
        if kind != EditKind::FilterRules || flags >= 16 || row.key != u32::MAX { return Err(BAD.into()); }
        changes.filter_node = None;
        let mut set = FilterSet { rules: std::mem::take(&mut changes.filters) };
        if max != u32::MAX { set.rules.push(Filter::MaxLength(max)); }
        if flags & 1 == 0 { set.rules.push(Filter::SingleLine); }
        if flags & 8 != 0 { set.rules.push(Filter::Charset(Charset::Decimal)); }
        changes.edit = Some((node, flags, set));
    }
    let ops = &mut changes.ops;
    for row in &commit.operations {
        let h = target(row.target)?;
        let arg = row.argument;
        let aux = row.auxiliary;
        match OperationKind::from_u32(row.kind).ok_or(BAD)? {
            OperationKind::Insert => {
                if matches!(ui.kind(h), K_TEXT | K_ICON | K_IMAGE | K_PATH) { return Err(BAD.into()); }
                let c = lookup(arg)?;
                let b = if aux == u32::MAX { 0 } else { lookup(aux)? };
                let parent = |id| moved.get(&id).copied().unwrap_or_else(|| ui.parent(id));
                if b != 0 && parent(b) != h { return Err(BAD.into()); }
                if b == c { continue; }
                let mut a = h;
                while a != 0 {
                    if a == c { return Err(BAD.into()); }
                    a = parent(a);
                }
                moved.insert(c, h);
                ops.push(Mutation::Insert(h, c, b));
            }
            OperationKind::EventMask if aux == 0 => ops.push(Mutation::Mask(h, arg)),
            OperationKind::Text if aux == 0 && ui.kind(h) == K_TEXT => ops.push(Mutation::Text(h, string(arg)?)),
            OperationKind::Style if aux == 0 && ui.kind(h) != K_TEXT && (arg as usize) < commit.styles.len() => {
                let style = commit.styles[arg as usize];
                let (prop, mode, v) = (style.property, style.mode, style.value);
                if !valid_style(prop, mode, v) || !v.is_finite() { return Err(BAD.into()); }
                ops.push(Mutation::Style(h, prop, mode, v));
            }
            _ => return Err(BAD.into()),
        }
    }
    Ok(())
}

const EVENT_BYTES: usize = 4 * UiEvent::WORDS;

enum Pending {
    Ordered(Event),
    Completed(AnimTicket),
}

/// Events and completions are never overwritten. A consumer withholding FREE
/// keeps the entire next batch queued, including terminal animation records.
pub struct EventSeg {
    pub(super) block: SharedBytes,
    queue: VecDeque<Pending>,
    tickets: HandlePool<AnimTicket>,
    completed: HashMap<AnimTicket, Event>,
    pub(crate) edits: Option<SharedBytes>,
}

impl EventSeg {
    pub fn new(payload: usize) -> Result<Self> {
        if !(UI_EVENTS.header_bytes() + EVENT_BYTES..=BUDGET).contains(&payload) { return Err(BAD.into()); }
        Ok(Self {
            block: SharedBytes::new(64 + payload)?,
            queue: VecDeque::new(),
            tickets: HandlePool::default(),
            completed: HashMap::new(), edits: None,
        })
    }
    pub fn buffer(&self) -> SharedBytes { self.block.clone() }
    pub fn capacity(&self) -> usize { (self.block.len() - 64 - UI_EVENTS.header_bytes()) / EVENT_BYTES }
    pub fn pending(&self) -> usize { self.queue.len() }
    pub fn reserve(&mut self) -> Option<AnimTicket> { self.tickets.allocate() }
    pub fn complete(&mut self, ticket: AnimTicket, event: Event) -> bool {
        if !self.tickets.contains(ticket) || self.completed.contains_key(&ticket) { return false; }
        self.completed.insert(ticket, event);
        self.queue.push_back(Pending::Completed(ticket));
        true
    }

    pub fn push(&mut self, event: Event) {
        if matches!(event.kind, CompositorEventKind::AnimationEnd | CompositorEventKind::Removed | CompositorEventKind::ValueEnd | CompositorEventKind::ExitSettled | CompositorEventKind::MenuResult) {
            if let Some(ticket) = self.reserve() {
                self.complete(ticket, event);
                return;
            }
        }
        self.queue.push_back(Pending::Ordered(event));
    }

    #[cfg(test)]
    pub(crate) fn for_records(n: usize) -> Self {
        Self::new(UI_EVENTS.header_bytes() + n * EVENT_BYTES).unwrap()
    }

    // Consume the published packet as the TS event ring does (kind, target, frame, sequence, a, b per record).
    #[cfg(test)]
    pub(crate) fn read_records(&self) -> Vec<f64> {
        let bytes = self.block.snapshot_segment(0, self.block.len() - 64, UI_EVENTS.magic_word(), UI_EVENTS.version(),
            &UI_EVENTS.kinds()).unwrap();
        let mut records = Vec::new();
        for e in UiEvents::decode(&bytes).unwrap().events {
            let target = u64::from(e.target.slot) + super::SLOT_BASE * u64::from(e.target.generation);
            records.extend([e.kind as f64, target as f64, e.frame as f64, e.sequence as f64, e.a, e.b]);
        }
        records
    }

    pub(crate) fn publish_edits(&mut self, batch: EditEvents) -> Result<u32> {
        let packet = batch.encode()?;
        let size = 64 + packet.len();
        if self.edits.as_ref().is_none_or(|slot| slot.len() < size) {
            self.edits = Some(SharedBytes::new(size.next_power_of_two())?);
        }
        self.edits.as_ref().unwrap().publish_segment(0, &packet)?;
        let flags = UiEventFlags::HasEditEvents as u32;
        self.block.publish_segment(0, &UiEvents { flags, ..Default::default() }.encode()?)?;
        Ok(flags)
    }

    pub fn publish(&mut self) -> Result<u32> {
        let n = self.queue.len().min(self.capacity());
        if n == 0 { return Ok(0); }
        let mut events = Vec::with_capacity(n);
        for item in self.queue.iter().take(n) {
            let (e, ticket) = match item {
                Pending::Ordered(e) => (e, Handle::default()),
                Pending::Completed(t) => (&self.completed[t], Handle::new(t.slot(), t.generation())?),
            };
            let raw = u64::from(e.id) | (u64::from(e.high) << 32);
            let target = Handle::new((raw % super::SLOT_BASE) as u32, (raw / super::SLOT_BASE) as u32)?;
            let d = e.detail;
            events.push(UiEvent {
                a: e.a, b: e.b, target, ticket, kind: e.kind, frame: e.frame, sequence: e.seq, reserved: 0,
                pressure: d.pressure, radius: d.radius, buttons: d.buttons, modifiers: d.modifiers, pointer: d.pointer, device: d.device,
            });
        }
        self.block.publish_segment(0, &UiEvents { flags: 0, events }.encode()?)?;
        for item in self.queue.drain(..n) {
            match item {
                Pending::Completed(ticket) => {
                    self.completed.remove(&ticket);
                    self.tickets.release(ticket);
                }
                Pending::Ordered(_) => {}
            }
        }
        Ok(n as u32)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    // SharedBytes needs the real runtime and the test program's allocator.
    use lith_core_test_program as _;
    use lith_runtime as _;

    use super::super::protocol::{ExitLease, NodeReference, Operation, PaletteRange, SemanticsRow};

    fn node(handle: i64) -> NodeReference {
        let h = NodeHandle::from_number(handle as f64).unwrap();
        NodeReference { node: Handle { slot: h.slot(), generation: h.generation() } }
    }

    /// One UiCommit chunk of transaction 7 that sets `handle`'s event mask.
    fn packet(handle: i64, index: u32, last: bool, mask: u32) -> Vec<u8> {
        UiCommit {
            transaction: 7, chunk: index, last: u32::from(last), handles: vec![node(handle)],
            operations: vec![Operation { kind: OperationKind::EventMask as u32, target: 0, argument: mask, auxiliary: 0 }],
            ..Default::default()
        }.encode().unwrap()
    }

    #[test]
    fn marker_is_a_child_and_before_reference_only() {
        let mut ui = Ui::new();
        let root = ui.create_element(1);
        let marker = ui.create_element(K_MARKER as i32);
        let child = ui.create_element(1);
        let mut channel = UiCommitSeg::new(1024).unwrap();
        let insert = |target, argument, auxiliary| Operation {
            kind: OperationKind::Insert as u32, target, argument, auxiliary,
        };
        let mut commit = UiCommit {
            last: 1, handles: vec![node(root), node(marker), node(child)],
            operations: vec![insert(0, 1, u32::MAX), insert(0, 2, 1), insert(1, 2, u32::MAX)],
            ..Default::default()
        };
        channel.buffer().publish_segment(0, &commit.encode().unwrap()).unwrap();
        assert!(channel.flush_chunk(&mut ui, 0, 0, true).is_err());
        assert_eq!(ui.mount_link(root, 1), 0);
        commit.operations.pop();
        channel.buffer().publish_segment(0, &commit.encode().unwrap()).unwrap();
        channel.flush_chunk(&mut ui, 0, 0, true).unwrap();
        assert_eq!(ui.mount_link(root, 1), child);
        assert_eq!(ui.mount_link(child, 3), marker);
        assert_eq!(ui.next_sibling(child), 0);
    }

    #[test]
    fn chunk_validation_precedes_all_mutations_and_scrubs_even_malformed_input() {
        let mut channel = UiCommitSeg::new(256).unwrap();
        let sab = channel.buffer();
        let mut ui = Ui::new();
        let a = ui.create_element(1);
        let b = ui.create_element(1);
        sab.publish_segment(0, &packet(a, 0, false, 3)).unwrap();
        channel.flush_chunk(&mut ui, 7, 0, false).unwrap();
        assert_eq!(ui.event_mask(a), 0);
        ui.remove(b);
        let replacement = ui.create_element(1);
        sab.publish_segment(0, &packet(b, 1, true, 4)).unwrap();
        assert!(channel.flush_chunk(&mut ui, 7, 1, true).is_err());
        assert_eq!(ui.event_mask(a), 0);
        assert_eq!(ui.event_mask(replacement), 0);
        let mut malformed = packet(a, 0, true, 1);
        put(&mut malformed, 40, &[u32::MAX]); // the first section's start
        malformed.resize(256, 0); // a stray byte at the end of the slot capacity
        malformed[255] = 123;
        sab.publish_segment(0, &malformed).unwrap();
        assert!(channel.flush_chunk(&mut ui, 7, 0, true).is_err());
        let mut snapshot = [1; 320];
        sab.read_snapshot(0, &mut snapshot).unwrap();
        assert_eq!(snapshot, [0; 320]);
        sab.publish_segment(0, &packet(a, 0, false, 3)).unwrap();
        channel.flush_chunk(&mut ui, 7, 0, false).unwrap();
        sab.publish_segment(0, &packet(replacement, 1, true, 4)).unwrap();
        channel.flush_chunk(&mut ui, 7, 1, true).unwrap();
        assert_eq!(ui.event_mask(a), 3);
        assert_eq!(ui.event_mask(replacement), 4);
    }

    /// For UiCommit, TS -> Rust: the packet the Lapis host wrote (packages/lapis/test/host/ui-commit.test.mjs
    /// pins packages/lapis/test/host/ui-commit.bin) applies here: an insert, an event mask, a scalar style with its f64,
    /// and text with CJK, an emoji and a lone surrogate (WTF-8).
    #[test]
    fn applies_the_typescript_writer_fixture() {
        let mut ui = Ui::new();
        let (parent, child) = (ui.create_element(1), ui.create_element(1));
        let text = ui.create_text(Vec::new());
        assert_eq!([parent, child, text], [16777217, 16777218, 16777219], "fixture handles");
        let bytes = std::fs::read(concat!(env!("CARGO_MANIFEST_DIR"), "/../../packages/lapis/test/host/ui-commit.bin")).unwrap();
        let mut channel = UiCommitSeg::new(65536).unwrap();
        channel.buffer().write_atomic_bytes(0, &bytes).unwrap();
        channel.flush_chunk(&mut ui, 0, 0, true).unwrap();
        assert_eq!(ui.parent(child), parent);
        assert_eq!(ui.event_mask(child), 5);
        assert_eq!(ui.text(text), "中文😀".encode_utf16().chain([0xd800]).collect::<Vec<_>>());
    }

    /// Exit leases and scoped palettes travel in the commit; a stale node or a malformed palette abandons it.
    #[test]
    fn stale_lease_and_palette_are_refused() {
        let mut ui = Ui::new();
        let (a, gone) = (ui.create_element(1), ui.create_element(1));
        ui.remove(gone);
        let mut channel = UiCommitSeg::new(1024).unwrap();
        let send = |channel: &mut UiCommitSeg, ui: &mut Ui, node: i64, lease: bool, values: &[f64]| {
            let mut commit = UiCommit { last: 1, handles: vec![self::node(node)], palette_values: values.to_vec(), ..Default::default() };
            if lease {
                commit.exit_leases.push(ExitLease { node: 0, ticket: 9, pop: 1, reserved: 0 });
            } else {
                commit.palettes.push(PaletteRange { node: 0, offset: 0, count: values.len() as u32, reserved: 0 });
            }
            channel.buffer().publish_segment(0, &commit.encode().unwrap()).unwrap();
            channel.flush_chunk(ui, 0, 0, true)
        };
        assert!(send(&mut channel, &mut ui, a, true, &[]).is_ok());
        assert!(send(&mut channel, &mut ui, gone, true, &[]).is_err(), "stale lease");
        assert!(send(&mut channel, &mut ui, a, false, &[0., 0xabcdef80u32 as f64, 0x010203ffu32 as f64]).is_ok());
        assert!(send(&mut channel, &mut ui, gone, false, &[0., 1., 2.]).is_err(), "stale palette");
        assert!(send(&mut channel, &mut ui, a, false, &[0.5]).is_err(), "malformed palette");
    }

    #[test]
    fn semantics_rows_build_records_and_a_bad_row_abandons_the_commit() {
        use SemanticsKind::*;
        let mut ui = Ui::new();
        let (root, field) = (ui.create_element(1), ui.create_element(7));
        let gone = ui.create_element(1);
        ui.remove(gone);
        let marker = ui.create_element(K_MARKER as i32);
        let row = |kind: SemanticsKind, auxiliary, value| SemanticsRow { kind: kind as u32, auxiliary, value };
        let rows = [
            row(Begin, 1, root as f64), row(Focus, 0, field as f64), row(Removed, 0, gone as f64),
            row(Record, 0, root as f64), row(Children, 0, field as f64),
            row(Record, 1, field as f64), row(Name, 2, 0.), row(Value, 3, 0.), row(Flags, 0, 4.), row(ValueNow, 0, -0.5),
        ];
        let mut channel = UiCommitSeg::new(1024).unwrap();
        let mut send = |rows: &[SemanticsRow]| {
            let mut commit = UiCommit { last: 1, semantics: rows.to_vec(), ..Default::default() };
            for s in ["Window", "TextInput", "name", "", "spare"] { commit.strings.push(s.as_bytes()); }
            channel.buffer().publish_segment(0, &commit.encode().unwrap()).unwrap();
            channel.receive(&ui, 0, 0, true)
        };
        let changes = send(&rows).unwrap();
        assert_eq!(changes.semantics, Some((true, root, field)));
        assert_eq!(changes.removed, [gone]);
        use accesskit::Role;
        assert_eq!(changes.records, [
            crate::ui::semantics::Record { id: root, role: Role::Window, children: vec![field], ..Default::default() },
            crate::ui::semantics::Record {
                id: field, role: Role::TextInput, name: "name".into(), value: Some(String::new()), flags: 4, value_now: Some(-0.5), ..Default::default()
            },
        ]);
        let bad = [
            (0, row(Begin, 2, root as f64)), (0, row(Begin, 1, gone as f64)), (0, row(Begin, 1, marker as f64)), (0, row(Focus, 0, field as f64)),
            (0, row(Record, 0, root as f64)), (1, row(Begin, 0, root as f64)), (1, row(Focus, 0, gone as f64)), (1, row(Removed, 0, 0.5)),
            (3, row(Name, 2, 0.)), (3, row(Record, 2, root as f64)), (3, row(Record, 9, root as f64)), (3, row(Record, 0, gone as f64)),
            (6, row(Name, 1, 0.)), (6, row(Name, 5, 0.)), (6, row(Name, u32::MAX, 0.)), (6, row(Checked, 0, 3.)),
            (6, SemanticsRow { kind: 31, auxiliary: 0, value: 0. }),
        ];
        for (at, row) in bad {
            assert!(send(&[&rows[..at], &[row]].concat()).is_err(), "{at} {row:?}");
        }
    }

    /// The two sides have to be of one build: another version is refused by name, and the next packet still applies.
    #[test]
    fn another_version_is_named() {
        let mut ui = Ui::new();
        let text = ui.create_text(Vec::new());
        let mut channel = UiCommitSeg::new(4096).unwrap();
        let good = UiCommit { transaction: 7, last: 1, handles: vec![node(text)], ..Default::default() }.encode().unwrap();
        assert_eq!(UI_COMMIT.version() >> 16, 2);
        let mut old = good.clone();
        put(&mut old, 4, &[UI_COMMIT.version() - (1 << 16)]);
        channel.buffer().publish_segment(0, &old).unwrap();
        let error = format!("{:?}", channel.receive(&ui, 7, 0, true).err().unwrap());
        assert!(error.contains("UiCommit 0001") && error.contains("compositor 0002") && error.contains("different builds"), "{error}");
        channel.buffer().publish_segment(0, &good).unwrap();
        assert!(channel.receive(&ui, 7, 0, true).is_ok());
    }

    /// `Open` says what it opens: a value that is not agreed on is refused, not taken for a plain field.
    #[test]
    fn open_takes_only_the_kinds_it_knows() {
        let mut ui = Ui::new();
        let root = ui.create_element(1);
        let mut channel = UiCommitSeg::new(4096).unwrap();
        for flags in 0..5 {
            let row = EditCommand { kind: EditKind::Open as u32, target: root as f64, flags, key: u32::MAX, value: u32::MAX, ..Default::default() };
            let chunk = UiCommit { transaction: 7, last: 1, edit_commands: vec![row], ..Default::default() };
            channel.buffer().publish_segment(0, &chunk.encode().unwrap()).unwrap();
            assert_eq!(channel.receive(&ui, 7, 0, true).is_ok(), flags < 3, "{flags}");
        }
    }

    /// A field is configured by its handle, as it is attached and opened, not by its place in the packet's table.
    #[test]
    fn a_configured_field_is_named_by_its_handle() {
        let mut ui = Ui::new();
        let (field, marker, gone) = (ui.create_element(7), ui.create_element(K_MARKER as i32), ui.create_element(7));
        ui.remove(gone);
        let mut channel = UiCommitSeg::new(4096).unwrap();
        let mut send = |kind: EditKind, target: f64, key| {
            let row = EditCommand { kind: kind as u32, target, key, value: if kind == EditKind::FilterRules { 9 } else { 0 }, ..Default::default() };
            let chunk = UiCommit { transaction: 7, last: 1, handles: vec![node(field)], edit_commands: vec![row], ..Default::default() };
            channel.buffer().publish_segment(0, &chunk.encode().unwrap()).unwrap();
            channel.receive(&ui, 7, 0, true).map(|c| c.edit.map(|e| e.0).or(c.traits.map(|t| t.0)))
        };
        for (kind, key) in [(EditKind::FilterRules, u32::MAX), (EditKind::KeyboardTraits, 0)] {
            assert_eq!(send(kind, field as f64, key).unwrap(), Some(field));
            for other in [0., marker as f64, gone as f64, field as f64 + 0.5] { assert!(send(kind, other, key).is_err(), "{other}"); }
        }
    }

    /// Every kind of row reads the same strings wherever the writer's packets end: between two strings, inside one, inside
    /// a surrogate pair, with a string over three chunks.
    #[test]
    fn strings_cut_between_chunks_join_for_every_row_kind() {
        let mut ui = Ui::new();
        let (root, field, leaf) = (ui.create_element(1), ui.create_element(7), ui.create_text(Vec::new()));
        let edit = |kind: EditKind, target, key, value| EditCommand { kind: kind as u32, target, key, value, ..Default::default() };
        let semantic = |kind: SemanticsKind, auxiliary, value| SemanticsRow { kind: kind as u32, auxiliary, value };
        let commit = |handle: i64| UiCommit { transaction: 7, handles: vec![node(handle)], ..Default::default() };
        let cases = [
            (vec!["a中😀\u{1f}b", "Insert", "x😀y", "TextInput", "名字"], UiCommit {
                operations: vec![Operation { kind: OperationKind::Text as u32, ..Default::default() }],
                edit_commands: vec![edit(EditKind::Key, 5., 1, 2)],
                semantics: vec![
                    semantic(SemanticsKind::Begin, 1, root as f64), semantic(SemanticsKind::Record, 3, field as f64), semantic(SemanticsKind::Name, 4, 0.),
                ],
                ..commit(leaf)
            }),
            (vec!["mask\u{1f}#😀#", "singleLine"], UiCommit {
                edit_commands: vec![edit(EditKind::Filter, field as f64, 0, 0), edit(EditKind::Filter, field as f64, 1, 0), edit(EditKind::FilterRules, field as f64, u32::MAX, 9)],
                ..Default::default()
            }),
            (vec!["passwordRules", "😀\u{1e}\u{1f}", "type", ""], UiCommit {
                edit_commands: vec![
                    edit(EditKind::KeyboardTraits, field as f64, 0, 0), edit(EditKind::Attribute, field as f64, 0, 1), edit(EditKind::Attribute, field as f64, 2, 3),
                ],
                ..Default::default()
            }),
        ];
        let mut channel = UiCommitSeg::new(4096).unwrap();
        // The packets of one transaction (its strings and `open`); the rows follow in the last.
        let mut send = |rows: &UiCommit, packets: &[(Vec<Vec<u8>>, u32)]| -> Result<String> {
            for (i, (strings, open)) in packets.iter().enumerate() {
                let last = i + 1 == packets.len();
                let mut chunk = UiCommit { transaction: 7, chunk: i as u32, last: last.into(), open: *open, ..Default::default() };
                if last {
                    chunk.handles.clone_from(&rows.handles);
                    chunk.operations.clone_from(&rows.operations);
                    chunk.semantics.clone_from(&rows.semantics);
                    chunk.edit_commands.clone_from(&rows.edit_commands);
                }
                for s in strings { chunk.strings.push(s); }
                channel.buffer().publish_segment(0, &chunk.encode().unwrap()).unwrap();
                let mut changes = channel.receive(&ui, 7, i as u32, last)?;
                if last {
                    let read = format!("{:?}", (&changes.commands, &changes.records, &changes.traits, &changes.edit));
                    changes.apply(&mut ui);
                    return Ok(format!("{read} {:?}", ui.text(leaf)));
                }
            }
            unreachable!()
        };
        // WTF-8 of UTF-16 units, as segments.ts writes them
        let bytes = |units: &[u16]| char::decode_utf16(units.iter().copied()).flat_map(|c| match c {
            Ok(c) => c.to_string().into_bytes(),
            Err(e) => { let u = e.unpaired_surrogate(); vec![0xed, 0x80 | (u >> 6 & 63) as u8, 0x80 | (u & 63) as u8] }
        }).collect::<Vec<_>>();
        for (strings, rows) in &cases {
            let units: Vec<Vec<u16>> = strings.iter().map(|s| s.encode_utf16().collect()).collect();
            let all: Vec<_> = units.iter().map(|s| bytes(s)).collect();
            let whole = send(rows, &[(all.clone(), 0)]).unwrap();
            for (k, s) in units.iter().enumerate() {
                assert_eq!(send(rows, &[(all[..k].to_vec(), 0), (all[k..].to_vec(), 0)]).unwrap(), whole, "before string {k}");
                for a in 0..=s.len() {
                    let head = |end: usize| [&all[..k], &[bytes(&s[..end])]].concat();
                    let tail = |start: usize| [&[bytes(&s[start..])][..], &all[k + 1..]].concat();
                    assert_eq!(send(rows, &[(head(a), 1), (tail(a), 0)]).unwrap(), whole, "string {k} cut at {a}");
                    for b in a..=s.len() {
                        assert_eq!(send(rows, &[(head(a), 1), (vec![bytes(&s[a..b])], 1), (tail(b), 0)]).unwrap(), whole, "string {k} cut at {a}, {b}");
                    }
                }
            }
            assert!(send(rows, &[(all.clone(), 1)]).is_err(), "open at the end");
            assert!(send(rows, &[(all.clone(), 2)]).is_err(), "not a flag");
            assert!(send(rows, &[(all.clone(), 1), (vec![], 0)]).is_err(), "no continuation");
            assert!(send(rows, &[(vec![], 1), (all.clone(), 0)]).is_err(), "nothing to continue");
            assert!(send(rows, &[(all[1..].to_vec(), 0)]).is_err(), "a missing string");
            assert_eq!(send(rows, &[(all, 0)]).unwrap(), whole, "a refused transaction leaves nothing behind");
        }
        // Each string belongs to one row.
        let (strings, rows) = &cases[0];
        let twice = UiCommit { edit_commands: vec![edit(EditKind::Key, 5., 1, 1)], ..commit(leaf) };
        let all: Vec<_> = strings.iter().map(|s| s.as_bytes().to_vec()).collect();
        assert!(send(&twice, &[(all.clone(), 0)]).is_err());
        assert!(send(rows, &[(all, 0)]).is_ok());
    }

    #[test]
    fn wtf8_rejects_overlong_sequences_and_preserves_lone_surrogates() {
        assert_eq!(text(&[0x61,0xed,0xa0,0x80,0xf0,0x9f,0x98,0x80]).unwrap(), [97,0xd800,0xd83d,0xde00]);
        assert!(text(&[0xc0, 0x80]).is_err());
        assert!(text(&[0xed, 0xb0]).is_err());
    }

    /// For UiEvents: a 53-bit target (slot 2^24 - 1, generation 2^29 - 1), a completion ticket, a slot filled
    /// exactly, and the rest chunked into the next packet once the reader releases the slot. The first packet is the
    /// fixture packages/lapis/test/host/ui-events.test.mjs reads with the generated TS reader.
    #[test]
    fn ui_events_round_trip_full_slot_and_chunking() {
        let mut channel = EventSeg::new(UI_EVENTS.header_bytes() + 3 * EVENT_BYTES).unwrap();
        let sab = channel.buffer();
        use super::super::SLOT_BASE;
        let wide = (1u64 << 53) - 1;
        let event = |kind, raw: u64, seq, a, b| Event {
            kind, id: raw as u32, high: (raw >> 32) as u32, frame: 7, seq, a, b,
            detail: crate::wire::PointerDetail { pressure: 0.65, radius: 3.5, buttons: 1, modifiers: 2, pointer: 17, device: 2 },
        };
        channel.push(event(3, wide, 1, -0.5, 1e300));
        channel.push(event(CompositorEventKind::AnimationEnd, SLOT_BASE + 1, 2, 0., f64::from_bits(0x7ff8_0000_0000_1234)));
        channel.push(event(5, 2 * SLOT_BASE + 2, 3, 640., 480.));
        channel.push(event(6, 0, 4, 1., 2.));
        assert_eq!(channel.capacity(), 3);
        assert_eq!(channel.publish().unwrap(), 3);
        let mut block = vec![0; sab.len()];
        sab.read_snapshot(0, &mut block).unwrap();
        let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../../packages/lapis/test/host/ui-events.bin");
        if std::env::var("LITH_UPDATE_GOLDEN").as_deref() == Ok("1") { std::fs::write(path, &block).unwrap(); }
        assert_eq!(std::fs::read(path).unwrap(), block, "UiEvents bytes changed: rerun with LITH_UPDATE_GOLDEN=1");
        assert!(channel.publish().is_err(), "the slot is still READY");
        let records = channel.read_records();
        assert_eq!(records[..6], [3., wide as f64, 7., 1., -0.5, 1e300]);
        assert_eq!(records[6..9], [CompositorEventKind::AnimationEnd as f64, (SLOT_BASE + 1) as f64, 7.]);
        assert_eq!(records[11].to_bits(), 0x7ff8_0000_0000_1234);
        assert_eq!(records.len(), 18);
        assert_eq!(channel.publish().unwrap(), 1, "the fourth event follows in the next packet");
        assert_eq!(channel.read_records(), [6., 0., 7., 4., 1., 2.]);
    }

    #[test]
    fn stalled_consumer_preserves_all_completions_and_rejects_duplicate_tickets() {
        let mut channel = EventSeg::new(UI_EVENTS.header_bytes() + EVENT_BYTES).unwrap();
        let sab = channel.buffer();
        let make = |seq| Event { kind: CompositorEventKind::AnimationEnd, seq, ..Default::default() };
        for seq in 0..1024 {
            let ticket = channel.reserve().unwrap();
            assert!(channel.complete(ticket, make(seq)));
            assert!(!channel.complete(ticket, make(seq)));
        }
        for seq in 0..1024 {
            assert_eq!(channel.publish().unwrap(), 1);
            if seq < 1023 { assert!(channel.publish().is_err()); }
            let bytes = sab.snapshot_segment(0, sab.len() - 64, UI_EVENTS.magic_word(), UI_EVENTS.version(),
                &UI_EVENTS.kinds()).unwrap();
            let event = UiEvents::decode(&bytes).unwrap().events[0];
            assert_eq!(event.sequence, seq);
            let ticket = AnimTicket::new(event.ticket.slot, event.ticket.generation).unwrap();
            assert!(!channel.complete(ticket, make(seq)));
        }
        assert!(channel.completed.is_empty());
        assert_eq!(channel.publish().unwrap(), 0);
    }
}
