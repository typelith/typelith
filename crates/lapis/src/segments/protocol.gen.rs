// AUTO-GENERATED from tools/wire/sab-schemas.ts (`node tools/gen.mjs --only sab`). DO NOT EDIT.

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct UiEvent {
    pub a: f64,
    pub b: f64,
    pub target: lith_core::sab::Handle,
    pub ticket: lith_core::sab::Handle,
    pub kind: u32,
    pub frame: u32,
    pub sequence: u32,
    pub reserved: u32,
    pub pressure: f32,
    pub radius: f32,
    pub buttons: u32,
    pub modifiers: u32,
    pub pointer: u32,
    pub device: u32,
}

impl lith_core::sab::schema::Row for UiEvent {
    const FIELDS: &'static [lith_core::sab::schema::Field] = &[
        lith_core::sab::schema::Field { name: "a", scalar: lith_core::sab::schema::Scalar::F64 },
        lith_core::sab::schema::Field { name: "b", scalar: lith_core::sab::schema::Scalar::F64 },
        lith_core::sab::schema::Field { name: "target", scalar: lith_core::sab::schema::Scalar::Handle },
        lith_core::sab::schema::Field { name: "ticket", scalar: lith_core::sab::schema::Scalar::Handle },
        lith_core::sab::schema::Field { name: "kind", scalar: lith_core::sab::schema::Scalar::U32 },
        lith_core::sab::schema::Field { name: "frame", scalar: lith_core::sab::schema::Scalar::U32 },
        lith_core::sab::schema::Field { name: "sequence", scalar: lith_core::sab::schema::Scalar::U32 },
        lith_core::sab::schema::Field { name: "reserved", scalar: lith_core::sab::schema::Scalar::U32 },
        lith_core::sab::schema::Field { name: "pressure", scalar: lith_core::sab::schema::Scalar::F32 },
        lith_core::sab::schema::Field { name: "radius", scalar: lith_core::sab::schema::Scalar::F32 },
        lith_core::sab::schema::Field { name: "buttons", scalar: lith_core::sab::schema::Scalar::U32 },
        lith_core::sab::schema::Field { name: "modifiers", scalar: lith_core::sab::schema::Scalar::U32 },
        lith_core::sab::schema::Field { name: "pointer", scalar: lith_core::sab::schema::Scalar::U32 },
        lith_core::sab::schema::Field { name: "device", scalar: lith_core::sab::schema::Scalar::U32 },
    ];

    fn encode(&self, out: &mut [u32]) {
        { let b = self.a.to_bits(); out[0] = b as u32; out[1] = (b >> 32) as u32; }
        { let b = self.b.to_bits(); out[2] = b as u32; out[3] = (b >> 32) as u32; }
        out[4] = self.target.slot; out[5] = self.target.generation;
        out[6] = self.ticket.slot; out[7] = self.ticket.generation;
        out[8] = self.kind;
        out[9] = self.frame;
        out[10] = self.sequence;
        out[11] = self.reserved;
        out[12] = self.pressure.to_bits();
        out[13] = self.radius.to_bits();
        out[14] = self.buttons;
        out[15] = self.modifiers;
        out[16] = self.pointer;
        out[17] = self.device;
    }

    fn decode(words: &[u32]) -> Self {
        Self {
            a: f64::from_bits(u64::from(words[0]) | (u64::from(words[1]) << 32)),
            b: f64::from_bits(u64::from(words[2]) | (u64::from(words[3]) << 32)),
            target: lith_core::sab::schema::Handle { slot: words[4], generation: words[5] },
            ticket: lith_core::sab::schema::Handle { slot: words[6], generation: words[7] },
            kind: words[8],
            frame: words[9],
            sequence: words[10],
            reserved: words[11],
            pressure: f32::from_bits(words[12]),
            radius: f32::from_bits(words[13]),
            buttons: words[14],
            modifiers: words[15],
            pointer: words[16],
            device: words[17],
        }
    }
}

#[derive(Clone, Copy, Debug, Default)]
pub struct NodeReference {
    pub node: lith_core::sab::Handle,
}

impl lith_core::sab::schema::Row for NodeReference {
    const FIELDS: &'static [lith_core::sab::schema::Field] = &[
        lith_core::sab::schema::Field { name: "node", scalar: lith_core::sab::schema::Scalar::Handle },
    ];

    fn encode(&self, out: &mut [u32]) {
        out[0] = self.node.slot; out[1] = self.node.generation;
    }

    fn decode(words: &[u32]) -> Self {
        Self {
            node: lith_core::sab::schema::Handle { slot: words[0], generation: words[1] },
        }
    }
}

#[derive(Clone, Copy, Debug, Default)]
pub struct Operation {
    pub kind: u32,
    pub target: u32,
    pub argument: u32,
    pub auxiliary: u32,
}

impl lith_core::sab::schema::Row for Operation {
    const FIELDS: &'static [lith_core::sab::schema::Field] = &[
        lith_core::sab::schema::Field { name: "kind", scalar: lith_core::sab::schema::Scalar::U32 },
        lith_core::sab::schema::Field { name: "target", scalar: lith_core::sab::schema::Scalar::U32 },
        lith_core::sab::schema::Field { name: "argument", scalar: lith_core::sab::schema::Scalar::U32 },
        lith_core::sab::schema::Field { name: "auxiliary", scalar: lith_core::sab::schema::Scalar::U32 },
    ];

    fn encode(&self, out: &mut [u32]) {
        out[0] = self.kind;
        out[1] = self.target;
        out[2] = self.argument;
        out[3] = self.auxiliary;
    }

    fn decode(words: &[u32]) -> Self {
        Self {
            kind: words[0],
            target: words[1],
            argument: words[2],
            auxiliary: words[3],
        }
    }
}

#[derive(Clone, Copy, Debug, Default)]
pub struct StyleValue {
    pub property: u32,
    pub mode: u32,
    pub value: f64,
}

impl lith_core::sab::schema::Row for StyleValue {
    const FIELDS: &'static [lith_core::sab::schema::Field] = &[
        lith_core::sab::schema::Field { name: "property", scalar: lith_core::sab::schema::Scalar::U32 },
        lith_core::sab::schema::Field { name: "mode", scalar: lith_core::sab::schema::Scalar::U32 },
        lith_core::sab::schema::Field { name: "value", scalar: lith_core::sab::schema::Scalar::F64 },
    ];

    fn encode(&self, out: &mut [u32]) {
        out[0] = self.property;
        out[1] = self.mode;
        { let b = self.value.to_bits(); out[2] = b as u32; out[3] = (b >> 32) as u32; }
    }

    fn decode(words: &[u32]) -> Self {
        Self {
            property: words[0],
            mode: words[1],
            value: f64::from_bits(u64::from(words[2]) | (u64::from(words[3]) << 32)),
        }
    }
}

#[derive(Clone, Copy, Debug, Default)]
pub struct SemanticsRow {
    pub kind: u32,
    pub auxiliary: u32,
    pub value: f64,
}

impl lith_core::sab::schema::Row for SemanticsRow {
    const FIELDS: &'static [lith_core::sab::schema::Field] = &[
        lith_core::sab::schema::Field { name: "kind", scalar: lith_core::sab::schema::Scalar::U32 },
        lith_core::sab::schema::Field { name: "auxiliary", scalar: lith_core::sab::schema::Scalar::U32 },
        lith_core::sab::schema::Field { name: "value", scalar: lith_core::sab::schema::Scalar::F64 },
    ];

    fn encode(&self, out: &mut [u32]) {
        out[0] = self.kind;
        out[1] = self.auxiliary;
        { let b = self.value.to_bits(); out[2] = b as u32; out[3] = (b >> 32) as u32; }
    }

    fn decode(words: &[u32]) -> Self {
        Self {
            kind: words[0],
            auxiliary: words[1],
            value: f64::from_bits(u64::from(words[2]) | (u64::from(words[3]) << 32)),
        }
    }
}

#[derive(Clone, Copy, Debug, Default)]
pub struct EditCommand {
    pub target: f64,
    pub base_revision: f64,
    pub anchor: f64,
    pub head: f64,
    pub start: f64,
    pub end: f64,
    pub kind: u32,
    pub flags: u32,
    pub key: u32,
    pub value: u32,
}

impl lith_core::sab::schema::Row for EditCommand {
    const FIELDS: &'static [lith_core::sab::schema::Field] = &[
        lith_core::sab::schema::Field { name: "target", scalar: lith_core::sab::schema::Scalar::F64 },
        lith_core::sab::schema::Field { name: "base_revision", scalar: lith_core::sab::schema::Scalar::F64 },
        lith_core::sab::schema::Field { name: "anchor", scalar: lith_core::sab::schema::Scalar::F64 },
        lith_core::sab::schema::Field { name: "head", scalar: lith_core::sab::schema::Scalar::F64 },
        lith_core::sab::schema::Field { name: "start", scalar: lith_core::sab::schema::Scalar::F64 },
        lith_core::sab::schema::Field { name: "end", scalar: lith_core::sab::schema::Scalar::F64 },
        lith_core::sab::schema::Field { name: "kind", scalar: lith_core::sab::schema::Scalar::U32 },
        lith_core::sab::schema::Field { name: "flags", scalar: lith_core::sab::schema::Scalar::U32 },
        lith_core::sab::schema::Field { name: "key", scalar: lith_core::sab::schema::Scalar::U32 },
        lith_core::sab::schema::Field { name: "value", scalar: lith_core::sab::schema::Scalar::U32 },
    ];

    fn encode(&self, out: &mut [u32]) {
        { let b = self.target.to_bits(); out[0] = b as u32; out[1] = (b >> 32) as u32; }
        { let b = self.base_revision.to_bits(); out[2] = b as u32; out[3] = (b >> 32) as u32; }
        { let b = self.anchor.to_bits(); out[4] = b as u32; out[5] = (b >> 32) as u32; }
        { let b = self.head.to_bits(); out[6] = b as u32; out[7] = (b >> 32) as u32; }
        { let b = self.start.to_bits(); out[8] = b as u32; out[9] = (b >> 32) as u32; }
        { let b = self.end.to_bits(); out[10] = b as u32; out[11] = (b >> 32) as u32; }
        out[12] = self.kind;
        out[13] = self.flags;
        out[14] = self.key;
        out[15] = self.value;
    }

    fn decode(words: &[u32]) -> Self {
        Self {
            target: f64::from_bits(u64::from(words[0]) | (u64::from(words[1]) << 32)),
            base_revision: f64::from_bits(u64::from(words[2]) | (u64::from(words[3]) << 32)),
            anchor: f64::from_bits(u64::from(words[4]) | (u64::from(words[5]) << 32)),
            head: f64::from_bits(u64::from(words[6]) | (u64::from(words[7]) << 32)),
            start: f64::from_bits(u64::from(words[8]) | (u64::from(words[9]) << 32)),
            end: f64::from_bits(u64::from(words[10]) | (u64::from(words[11]) << 32)),
            kind: words[12],
            flags: words[13],
            key: words[14],
            value: words[15],
        }
    }
}

#[derive(Clone, Copy, Debug, Default)]
pub struct ExitLease {
    pub node: u32,
    pub ticket: u32,
    pub pop: u32,
    pub reserved: u32,
}

impl lith_core::sab::schema::Row for ExitLease {
    const FIELDS: &'static [lith_core::sab::schema::Field] = &[
        lith_core::sab::schema::Field { name: "node", scalar: lith_core::sab::schema::Scalar::U32 },
        lith_core::sab::schema::Field { name: "ticket", scalar: lith_core::sab::schema::Scalar::U32 },
        lith_core::sab::schema::Field { name: "pop", scalar: lith_core::sab::schema::Scalar::U32 },
        lith_core::sab::schema::Field { name: "reserved", scalar: lith_core::sab::schema::Scalar::U32 },
    ];

    fn encode(&self, out: &mut [u32]) {
        out[0] = self.node;
        out[1] = self.ticket;
        out[2] = self.pop;
        out[3] = self.reserved;
    }

    fn decode(words: &[u32]) -> Self {
        Self {
            node: words[0],
            ticket: words[1],
            pop: words[2],
            reserved: words[3],
        }
    }
}

#[derive(Clone, Copy, Debug, Default)]
pub struct PaletteRange {
    pub node: u32,
    pub offset: u32,
    pub count: u32,
    pub reserved: u32,
}

impl lith_core::sab::schema::Row for PaletteRange {
    const FIELDS: &'static [lith_core::sab::schema::Field] = &[
        lith_core::sab::schema::Field { name: "node", scalar: lith_core::sab::schema::Scalar::U32 },
        lith_core::sab::schema::Field { name: "offset", scalar: lith_core::sab::schema::Scalar::U32 },
        lith_core::sab::schema::Field { name: "count", scalar: lith_core::sab::schema::Scalar::U32 },
        lith_core::sab::schema::Field { name: "reserved", scalar: lith_core::sab::schema::Scalar::U32 },
    ];

    fn encode(&self, out: &mut [u32]) {
        out[0] = self.node;
        out[1] = self.offset;
        out[2] = self.count;
        out[3] = self.reserved;
    }

    fn decode(words: &[u32]) -> Self {
        Self {
            node: words[0],
            offset: words[1],
            count: words[2],
            reserved: words[3],
        }
    }
}

#[derive(Default, Debug)]
pub struct EditBatch {
    pub sid: f64,
    pub from_rev: f64,
    pub to_rev: f64,
    pub anchor: f64,
    pub head: f64,
    pub composing: f64,
    pub start: u32,
    pub end: u32,
    pub marked_start: u32,
    pub marked_end: u32,
}

impl lith_core::sab::schema::Row for EditBatch {
    const FIELDS: &'static [lith_core::sab::schema::Field] = &[
        lith_core::sab::schema::Field { name: "sid", scalar: lith_core::sab::schema::Scalar::F64 },
        lith_core::sab::schema::Field { name: "from_rev", scalar: lith_core::sab::schema::Scalar::F64 },
        lith_core::sab::schema::Field { name: "to_rev", scalar: lith_core::sab::schema::Scalar::F64 },
        lith_core::sab::schema::Field { name: "anchor", scalar: lith_core::sab::schema::Scalar::F64 },
        lith_core::sab::schema::Field { name: "head", scalar: lith_core::sab::schema::Scalar::F64 },
        lith_core::sab::schema::Field { name: "composing", scalar: lith_core::sab::schema::Scalar::F64 },
        lith_core::sab::schema::Field { name: "start", scalar: lith_core::sab::schema::Scalar::U32 },
        lith_core::sab::schema::Field { name: "end", scalar: lith_core::sab::schema::Scalar::U32 },
        lith_core::sab::schema::Field { name: "marked_start", scalar: lith_core::sab::schema::Scalar::U32 },
        lith_core::sab::schema::Field { name: "marked_end", scalar: lith_core::sab::schema::Scalar::U32 },
    ];

    fn encode(&self, out: &mut [u32]) {
        { let b = self.sid.to_bits(); out[0] = b as u32; out[1] = (b >> 32) as u32; }
        { let b = self.from_rev.to_bits(); out[2] = b as u32; out[3] = (b >> 32) as u32; }
        { let b = self.to_rev.to_bits(); out[4] = b as u32; out[5] = (b >> 32) as u32; }
        { let b = self.anchor.to_bits(); out[6] = b as u32; out[7] = (b >> 32) as u32; }
        { let b = self.head.to_bits(); out[8] = b as u32; out[9] = (b >> 32) as u32; }
        { let b = self.composing.to_bits(); out[10] = b as u32; out[11] = (b >> 32) as u32; }
        out[12] = self.start;
        out[13] = self.end;
        out[14] = self.marked_start;
        out[15] = self.marked_end;
    }

    fn decode(words: &[u32]) -> Self {
        Self {
            sid: f64::from_bits(u64::from(words[0]) | (u64::from(words[1]) << 32)),
            from_rev: f64::from_bits(u64::from(words[2]) | (u64::from(words[3]) << 32)),
            to_rev: f64::from_bits(u64::from(words[4]) | (u64::from(words[5]) << 32)),
            anchor: f64::from_bits(u64::from(words[6]) | (u64::from(words[7]) << 32)),
            head: f64::from_bits(u64::from(words[8]) | (u64::from(words[9]) << 32)),
            composing: f64::from_bits(u64::from(words[10]) | (u64::from(words[11]) << 32)),
            start: words[12],
            end: words[13],
            marked_start: words[14],
            marked_end: words[15],
        }
    }
}

#[derive(Default, Debug)]
pub struct EditAck {
    pub base_rev: f64,
    pub rev: f64,
    pub status: u32,
    pub reserved: u32,
}

impl lith_core::sab::schema::Row for EditAck {
    const FIELDS: &'static [lith_core::sab::schema::Field] = &[
        lith_core::sab::schema::Field { name: "base_rev", scalar: lith_core::sab::schema::Scalar::F64 },
        lith_core::sab::schema::Field { name: "rev", scalar: lith_core::sab::schema::Scalar::F64 },
        lith_core::sab::schema::Field { name: "status", scalar: lith_core::sab::schema::Scalar::U32 },
        lith_core::sab::schema::Field { name: "reserved", scalar: lith_core::sab::schema::Scalar::U32 },
    ];

    fn encode(&self, out: &mut [u32]) {
        { let b = self.base_rev.to_bits(); out[0] = b as u32; out[1] = (b >> 32) as u32; }
        { let b = self.rev.to_bits(); out[2] = b as u32; out[3] = (b >> 32) as u32; }
        out[4] = self.status;
        out[5] = self.reserved;
    }

    fn decode(words: &[u32]) -> Self {
        Self {
            base_rev: f64::from_bits(u64::from(words[0]) | (u64::from(words[1]) << 32)),
            rev: f64::from_bits(u64::from(words[2]) | (u64::from(words[3]) << 32)),
            status: words[4],
            reserved: words[5],
        }
    }
}

#[derive(Default, Debug)]
pub struct EditMutation {
    pub leaf: f64,
    pub rev: f64,
    pub seq: u32,
    pub start: u32,
    pub end: u32,
    pub text: u32,
    pub composition: u32,
    pub origin: u32,
    pub input_type: u32,
    pub anchor: u32,
    pub focus: u32,
    pub marked_start: u32,
    pub marked_end: u32,
    pub reserved: u32,
}

impl lith_core::sab::schema::Row for EditMutation {
    const FIELDS: &'static [lith_core::sab::schema::Field] = &[
        lith_core::sab::schema::Field { name: "leaf", scalar: lith_core::sab::schema::Scalar::F64 },
        lith_core::sab::schema::Field { name: "rev", scalar: lith_core::sab::schema::Scalar::F64 },
        lith_core::sab::schema::Field { name: "seq", scalar: lith_core::sab::schema::Scalar::U32 },
        lith_core::sab::schema::Field { name: "start", scalar: lith_core::sab::schema::Scalar::U32 },
        lith_core::sab::schema::Field { name: "end", scalar: lith_core::sab::schema::Scalar::U32 },
        lith_core::sab::schema::Field { name: "text", scalar: lith_core::sab::schema::Scalar::U32 },
        lith_core::sab::schema::Field { name: "composition", scalar: lith_core::sab::schema::Scalar::U32 },
        lith_core::sab::schema::Field { name: "origin", scalar: lith_core::sab::schema::Scalar::U32 },
        lith_core::sab::schema::Field { name: "input_type", scalar: lith_core::sab::schema::Scalar::U32 },
        lith_core::sab::schema::Field { name: "anchor", scalar: lith_core::sab::schema::Scalar::U32 },
        lith_core::sab::schema::Field { name: "focus", scalar: lith_core::sab::schema::Scalar::U32 },
        lith_core::sab::schema::Field { name: "marked_start", scalar: lith_core::sab::schema::Scalar::U32 },
        lith_core::sab::schema::Field { name: "marked_end", scalar: lith_core::sab::schema::Scalar::U32 },
        lith_core::sab::schema::Field { name: "reserved", scalar: lith_core::sab::schema::Scalar::U32 },
    ];

    fn encode(&self, out: &mut [u32]) {
        { let b = self.leaf.to_bits(); out[0] = b as u32; out[1] = (b >> 32) as u32; }
        { let b = self.rev.to_bits(); out[2] = b as u32; out[3] = (b >> 32) as u32; }
        out[4] = self.seq;
        out[5] = self.start;
        out[6] = self.end;
        out[7] = self.text;
        out[8] = self.composition;
        out[9] = self.origin;
        out[10] = self.input_type;
        out[11] = self.anchor;
        out[12] = self.focus;
        out[13] = self.marked_start;
        out[14] = self.marked_end;
        out[15] = self.reserved;
    }

    fn decode(words: &[u32]) -> Self {
        Self {
            leaf: f64::from_bits(u64::from(words[0]) | (u64::from(words[1]) << 32)),
            rev: f64::from_bits(u64::from(words[2]) | (u64::from(words[3]) << 32)),
            seq: words[4],
            start: words[5],
            end: words[6],
            text: words[7],
            composition: words[8],
            origin: words[9],
            input_type: words[10],
            anchor: words[11],
            focus: words[12],
            marked_start: words[13],
            marked_end: words[14],
            reserved: words[15],
        }
    }
}

#[derive(Default, Debug)]
pub struct EditIntent {
    pub anchor: f64,
    pub head: f64,
    pub start: u32,
    pub end: u32,
    pub seq: u32,
    pub kind: u32,
    pub name: u32,
    pub data: u32,
    pub mods: u32,
    pub items: u32,
}

impl lith_core::sab::schema::Row for EditIntent {
    const FIELDS: &'static [lith_core::sab::schema::Field] = &[
        lith_core::sab::schema::Field { name: "anchor", scalar: lith_core::sab::schema::Scalar::F64 },
        lith_core::sab::schema::Field { name: "head", scalar: lith_core::sab::schema::Scalar::F64 },
        lith_core::sab::schema::Field { name: "start", scalar: lith_core::sab::schema::Scalar::U32 },
        lith_core::sab::schema::Field { name: "end", scalar: lith_core::sab::schema::Scalar::U32 },
        lith_core::sab::schema::Field { name: "seq", scalar: lith_core::sab::schema::Scalar::U32 },
        lith_core::sab::schema::Field { name: "kind", scalar: lith_core::sab::schema::Scalar::U32 },
        lith_core::sab::schema::Field { name: "name", scalar: lith_core::sab::schema::Scalar::U32 },
        lith_core::sab::schema::Field { name: "data", scalar: lith_core::sab::schema::Scalar::U32 },
        lith_core::sab::schema::Field { name: "mods", scalar: lith_core::sab::schema::Scalar::U32 },
        lith_core::sab::schema::Field { name: "items", scalar: lith_core::sab::schema::Scalar::U32 },
    ];

    fn encode(&self, out: &mut [u32]) {
        { let b = self.anchor.to_bits(); out[0] = b as u32; out[1] = (b >> 32) as u32; }
        { let b = self.head.to_bits(); out[2] = b as u32; out[3] = (b >> 32) as u32; }
        out[4] = self.start;
        out[5] = self.end;
        out[6] = self.seq;
        out[7] = self.kind;
        out[8] = self.name;
        out[9] = self.data;
        out[10] = self.mods;
        out[11] = self.items;
    }

    fn decode(words: &[u32]) -> Self {
        Self {
            anchor: f64::from_bits(u64::from(words[0]) | (u64::from(words[1]) << 32)),
            head: f64::from_bits(u64::from(words[2]) | (u64::from(words[3]) << 32)),
            start: words[4],
            end: words[5],
            seq: words[6],
            kind: words[7],
            name: words[8],
            data: words[9],
            mods: words[10],
            items: words[11],
        }
    }
}

#[derive(Default, Debug)]
pub struct EditTransfer {
    pub mime: u32,
    pub data: u32,
}

impl lith_core::sab::schema::Row for EditTransfer {
    const FIELDS: &'static [lith_core::sab::schema::Field] = &[
        lith_core::sab::schema::Field { name: "mime", scalar: lith_core::sab::schema::Scalar::U32 },
        lith_core::sab::schema::Field { name: "data", scalar: lith_core::sab::schema::Scalar::U32 },
    ];

    fn encode(&self, out: &mut [u32]) {
        out[0] = self.mime;
        out[1] = self.data;
    }

    fn decode(words: &[u32]) -> Self {
        Self {
            mime: words[0],
            data: words[1],
        }
    }
}

#[derive(Debug, Default)]
pub struct UiEvents {
    pub flags: u32,
    pub events: ::std::vec::Vec<UiEvent>,
}

#[allow(dead_code)]
impl UiEvents {
    pub const SCHEMA: lith_core::sab::schema::Channel = lith_core::sab::schema::Channel {
        name: "UiEvents",
        magic: *b"LEVT",
        major: 1,
        version: 0x0001a529,
        direction: lith_core::sab::schema::Direction::RustToTypeScript,
        control: true,
        header: &["flags"],
        sections: &[
            lith_core::sab::schema::Section {
                name: "events",
                id: 1,
                body: lith_core::sab::schema::Body::Rows(<UiEvent as lith_core::sab::schema::Row>::FIELDS),
            },
        ],
        typescript: "packages/lapis/src/host/protocol/ui-events.gen.ts",
    };
    pub const EVENTS: usize = 0;

    pub fn encode(&self) -> lith_core::sab::Result<::std::vec::Vec<u8>> {
        Self::SCHEMA.encode(
            &[self.flags],
            &[
                &self.events as &dyn lith_core::sab::schema::SectionData,
            ],
        )
    }

    pub fn decode(packet: &[u8]) -> lith_core::sab::Result<Self> {
        let packet = lith_core::sab::schema::Packet::new(packet);
        Ok(Self {
            flags: packet.word(8),
            events: lith_core::sab::schema::SectionData::read(&packet, 0)?,
        })
    }
}

const _: () = {
    assert!(
        UiEvents::SCHEMA.version() == 0x0001a529
            && lith_core::sab::slot::FREE == 0
            && lith_core::sab::slot::WRITING == 1
            && lith_core::sab::slot::READY == 2
            && lith_core::sab::slot::CONTROL == 64
            && lith_core::sab::mirror::DATA == 8
            && lith_core::sab::mirror::RETRIES == 8
    );
};

#[derive(Debug, Default)]
pub struct UiCommit {
    pub transaction: u32,
    pub chunk: u32,
    pub last: u32,
    pub open: u32,
    pub handles: ::std::vec::Vec<NodeReference>,
    pub operations: ::std::vec::Vec<Operation>,
    pub styles: ::std::vec::Vec<StyleValue>,
    pub semantics: ::std::vec::Vec<SemanticsRow>,
    pub edit_commands: ::std::vec::Vec<EditCommand>,
    pub strings: lith_core::sab::BytePool,
    pub exit_leases: ::std::vec::Vec<ExitLease>,
    pub palettes: ::std::vec::Vec<PaletteRange>,
    pub palette_values: ::std::vec::Vec<f64>,
}

#[allow(dead_code)]
impl UiCommit {
    pub const SCHEMA: lith_core::sab::schema::Channel = lith_core::sab::schema::Channel {
        name: "UiCommit",
        magic: *b"LUI3",
        major: 2,
        version: 0x00025e41,
        direction: lith_core::sab::schema::Direction::TypeScriptToRustSlot,
        control: true,
        header: &["transaction", "chunk", "last", "open"],
        sections: &[
            lith_core::sab::schema::Section {
                name: "handles",
                id: 1,
                body: lith_core::sab::schema::Body::Rows(<NodeReference as lith_core::sab::schema::Row>::FIELDS),
            },
            lith_core::sab::schema::Section {
                name: "operations",
                id: 2,
                body: lith_core::sab::schema::Body::Rows(<Operation as lith_core::sab::schema::Row>::FIELDS),
            },
            lith_core::sab::schema::Section {
                name: "styles",
                id: 3,
                body: lith_core::sab::schema::Body::Rows(<StyleValue as lith_core::sab::schema::Row>::FIELDS),
            },
            lith_core::sab::schema::Section {
                name: "semantics",
                id: 4,
                body: lith_core::sab::schema::Body::Rows(<SemanticsRow as lith_core::sab::schema::Row>::FIELDS),
            },
            lith_core::sab::schema::Section {
                name: "edit_commands",
                id: 5,
                body: lith_core::sab::schema::Body::Rows(<EditCommand as lith_core::sab::schema::Row>::FIELDS),
            },
            lith_core::sab::schema::Section {
                name: "strings",
                id: 6,
                body: lith_core::sab::schema::Body::Pool,
            },
            lith_core::sab::schema::Section {
                name: "exit_leases",
                id: 7,
                body: lith_core::sab::schema::Body::Rows(<ExitLease as lith_core::sab::schema::Row>::FIELDS),
            },
            lith_core::sab::schema::Section {
                name: "palettes",
                id: 8,
                body: lith_core::sab::schema::Body::Rows(<PaletteRange as lith_core::sab::schema::Row>::FIELDS),
            },
            lith_core::sab::schema::Section {
                name: "palette_values",
                id: 9,
                body: lith_core::sab::schema::Body::Fixed(lith_core::sab::schema::Element::F64),
            },
        ],
        typescript: "packages/lapis/src/host/protocol/ui-commit.gen.ts",
    };
    pub const HANDLES: usize = 0;
    pub const OPERATIONS: usize = 1;
    pub const STYLES: usize = 2;
    pub const SEMANTICS: usize = 3;
    pub const EDIT_COMMANDS: usize = 4;
    pub const STRINGS: usize = 5;
    pub const EXIT_LEASES: usize = 6;
    pub const PALETTES: usize = 7;
    pub const PALETTE_VALUES: usize = 8;

    pub fn encode(&self) -> lith_core::sab::Result<::std::vec::Vec<u8>> {
        Self::SCHEMA.encode(
            &[self.transaction, self.chunk, self.last, self.open],
            &[
                &self.handles as &dyn lith_core::sab::schema::SectionData,
                &self.operations as &dyn lith_core::sab::schema::SectionData,
                &self.styles as &dyn lith_core::sab::schema::SectionData,
                &self.semantics as &dyn lith_core::sab::schema::SectionData,
                &self.edit_commands as &dyn lith_core::sab::schema::SectionData,
                &self.strings as &dyn lith_core::sab::schema::SectionData,
                &self.exit_leases as &dyn lith_core::sab::schema::SectionData,
                &self.palettes as &dyn lith_core::sab::schema::SectionData,
                &self.palette_values as &dyn lith_core::sab::schema::SectionData,
            ],
        )
    }

    pub fn decode(packet: &[u8]) -> lith_core::sab::Result<Self> {
        let packet = lith_core::sab::schema::Packet::new(packet);
        Ok(Self {
            transaction: packet.word(8),
            chunk: packet.word(12),
            last: packet.word(16),
            open: packet.word(20),
            handles: lith_core::sab::schema::SectionData::read(&packet, 0)?,
            operations: lith_core::sab::schema::SectionData::read(&packet, 1)?,
            styles: lith_core::sab::schema::SectionData::read(&packet, 2)?,
            semantics: lith_core::sab::schema::SectionData::read(&packet, 3)?,
            edit_commands: lith_core::sab::schema::SectionData::read(&packet, 4)?,
            strings: lith_core::sab::schema::SectionData::read(&packet, 5)?,
            exit_leases: lith_core::sab::schema::SectionData::read(&packet, 6)?,
            palettes: lith_core::sab::schema::SectionData::read(&packet, 7)?,
            palette_values: lith_core::sab::schema::SectionData::read(&packet, 8)?,
        })
    }
}

const _: () = {
    assert!(
        UiCommit::SCHEMA.version() == 0x00025e41
            && lith_core::sab::slot::FREE == 0
            && lith_core::sab::slot::WRITING == 1
            && lith_core::sab::slot::READY == 2
            && lith_core::sab::slot::CONTROL == 64
            && lith_core::sab::mirror::DATA == 8
            && lith_core::sab::mirror::RETRIES == 8
    );
};

#[derive(Default, Debug)]
pub struct EditEvents {
    pub batches: ::std::vec::Vec<EditBatch>,
    pub acknowledgments: ::std::vec::Vec<EditAck>,
    pub mutations: ::std::vec::Vec<EditMutation>,
    pub intents: ::std::vec::Vec<EditIntent>,
    pub transfers: ::std::vec::Vec<EditTransfer>,
    pub strings: lith_core::sab::BytePool,
    pub results: ::std::vec::Vec<f64>,
}

#[allow(dead_code)]
impl EditEvents {
    pub const SCHEMA: lith_core::sab::schema::Channel = lith_core::sab::schema::Channel {
        name: "EditEvents",
        magic: *b"LEDE",
        major: 1,
        version: 0x0001e5cb,
        direction: lith_core::sab::schema::Direction::RustToTypeScript,
        control: true,
        header: &[],
        sections: &[
            lith_core::sab::schema::Section {
                name: "batches",
                id: 1,
                body: lith_core::sab::schema::Body::Rows(<EditBatch as lith_core::sab::schema::Row>::FIELDS),
            },
            lith_core::sab::schema::Section {
                name: "acknowledgments",
                id: 2,
                body: lith_core::sab::schema::Body::Rows(<EditAck as lith_core::sab::schema::Row>::FIELDS),
            },
            lith_core::sab::schema::Section {
                name: "mutations",
                id: 3,
                body: lith_core::sab::schema::Body::Rows(<EditMutation as lith_core::sab::schema::Row>::FIELDS),
            },
            lith_core::sab::schema::Section {
                name: "intents",
                id: 4,
                body: lith_core::sab::schema::Body::Rows(<EditIntent as lith_core::sab::schema::Row>::FIELDS),
            },
            lith_core::sab::schema::Section {
                name: "transfers",
                id: 5,
                body: lith_core::sab::schema::Body::Rows(<EditTransfer as lith_core::sab::schema::Row>::FIELDS),
            },
            lith_core::sab::schema::Section {
                name: "strings",
                id: 6,
                body: lith_core::sab::schema::Body::Pool,
            },
            lith_core::sab::schema::Section {
                name: "results",
                id: 7,
                body: lith_core::sab::schema::Body::Fixed(lith_core::sab::schema::Element::F64),
            },
        ],
        typescript: "packages/lapis/src/host/protocol/edit-events.gen.ts",
    };
    pub const BATCHES: usize = 0;
    pub const ACKNOWLEDGMENTS: usize = 1;
    pub const MUTATIONS: usize = 2;
    pub const INTENTS: usize = 3;
    pub const TRANSFERS: usize = 4;
    pub const STRINGS: usize = 5;
    pub const RESULTS: usize = 6;

    pub fn encode(&self) -> lith_core::sab::Result<::std::vec::Vec<u8>> {
        Self::SCHEMA.encode(
            &[],
            &[
                &self.batches as &dyn lith_core::sab::schema::SectionData,
                &self.acknowledgments as &dyn lith_core::sab::schema::SectionData,
                &self.mutations as &dyn lith_core::sab::schema::SectionData,
                &self.intents as &dyn lith_core::sab::schema::SectionData,
                &self.transfers as &dyn lith_core::sab::schema::SectionData,
                &self.strings as &dyn lith_core::sab::schema::SectionData,
                &self.results as &dyn lith_core::sab::schema::SectionData,
            ],
        )
    }

    pub fn decode(packet: &[u8]) -> lith_core::sab::Result<Self> {
        let packet = lith_core::sab::schema::Packet::new(packet);
        Ok(Self {
            batches: lith_core::sab::schema::SectionData::read(&packet, 0)?,
            acknowledgments: lith_core::sab::schema::SectionData::read(&packet, 1)?,
            mutations: lith_core::sab::schema::SectionData::read(&packet, 2)?,
            intents: lith_core::sab::schema::SectionData::read(&packet, 3)?,
            transfers: lith_core::sab::schema::SectionData::read(&packet, 4)?,
            strings: lith_core::sab::schema::SectionData::read(&packet, 5)?,
            results: lith_core::sab::schema::SectionData::read(&packet, 6)?,
        })
    }
}

const _: () = {
    assert!(
        EditEvents::SCHEMA.version() == 0x0001e5cb
            && lith_core::sab::slot::FREE == 0
            && lith_core::sab::slot::WRITING == 1
            && lith_core::sab::slot::READY == 2
            && lith_core::sab::slot::CONTROL == 64
            && lith_core::sab::mirror::DATA == 8
            && lith_core::sab::mirror::RETRIES == 8
    );
};

#[repr(u32)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum OperationKind {
    Insert = 1,
    EventMask = 2,
    Text = 3,
    Style = 4,
}

#[allow(dead_code)]
impl OperationKind {
    pub const fn from_u32(value: u32) -> Option<Self> {
        match value {
            1 => Some(Self::Insert),
            2 => Some(Self::EventMask),
            3 => Some(Self::Text),
            4 => Some(Self::Style),
            _ => None,
        }
    }
}

#[repr(u32)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SemanticsKind {
    Begin = 1,
    Focus = 2,
    Removed = 3,
    Record = 4,
    Name = 5,
    Description = 6,
    Value = 7,
    Placeholder = 8,
    KeyShortcuts = 9,
    RoleDescription = 10,
    AuthorId = 11,
    Flags = 12,
    Checked = 13,
    Pressed = 14,
    Level = 15,
    PositionInSet = 16,
    SetSize = 17,
    ValueNow = 18,
    ValueMin = 19,
    ValueMax = 20,
    Current = 21,
    Orientation = 22,
    HasPopup = 23,
    Actions = 24,
    Controls = 25,
    DescribedBy = 26,
    Details = 27,
    ErrorMessage = 28,
    ActiveDescendant = 29,
    Children = 30,
}

#[allow(dead_code)]
impl SemanticsKind {
    pub const fn from_u32(value: u32) -> Option<Self> {
        match value {
            1 => Some(Self::Begin),
            2 => Some(Self::Focus),
            3 => Some(Self::Removed),
            4 => Some(Self::Record),
            5 => Some(Self::Name),
            6 => Some(Self::Description),
            7 => Some(Self::Value),
            8 => Some(Self::Placeholder),
            9 => Some(Self::KeyShortcuts),
            10 => Some(Self::RoleDescription),
            11 => Some(Self::AuthorId),
            12 => Some(Self::Flags),
            13 => Some(Self::Checked),
            14 => Some(Self::Pressed),
            15 => Some(Self::Level),
            16 => Some(Self::PositionInSet),
            17 => Some(Self::SetSize),
            18 => Some(Self::ValueNow),
            19 => Some(Self::ValueMin),
            20 => Some(Self::ValueMax),
            21 => Some(Self::Current),
            22 => Some(Self::Orientation),
            23 => Some(Self::HasPopup),
            24 => Some(Self::Actions),
            25 => Some(Self::Controls),
            26 => Some(Self::DescribedBy),
            27 => Some(Self::Details),
            28 => Some(Self::ErrorMessage),
            29 => Some(Self::ActiveDescendant),
            30 => Some(Self::Children),
            _ => None,
        }
    }
}

#[repr(u32)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EditKind {
    FilterRules = 1,
    Filter = 2,
    KeyboardTraits = 3,
    Attribute = 4,
    Open = 5,
    Close = 6,
    Focus = 7,
    PairRules = 8,
    KeyBindings = 9,
    Commit = 10,
    Select = 11,
    Attach = 12,
    Detach = 13,
    Value = 14,
    Snapshot = 15,
    Acknowledge = 16,
    Pointer = 17,
    Key = 18,
    Ime = 19,
    Transfer = 20,
    Item = 21,
    History = 22,
    PairsEnabled = 23,
    Atomic = 24,
    IntentMode = 25,
    Clipboard = 26,
    Tick = 27,
    Platform = 28,
    Listeners = 29,
    Reply = 30,
    Accessibility = 31,
    Resigned = 32,
    Changed = 33,
    Display = 34,
    Appearance = 35,
    Geometry = 36,
    Counters = 37,
    Latency = 38,
    Busy = 39,
}

#[allow(dead_code)]
impl EditKind {
    pub const fn from_u32(value: u32) -> Option<Self> {
        match value {
            1 => Some(Self::FilterRules),
            2 => Some(Self::Filter),
            3 => Some(Self::KeyboardTraits),
            4 => Some(Self::Attribute),
            5 => Some(Self::Open),
            6 => Some(Self::Close),
            7 => Some(Self::Focus),
            8 => Some(Self::PairRules),
            9 => Some(Self::KeyBindings),
            10 => Some(Self::Commit),
            11 => Some(Self::Select),
            12 => Some(Self::Attach),
            13 => Some(Self::Detach),
            14 => Some(Self::Value),
            15 => Some(Self::Snapshot),
            16 => Some(Self::Acknowledge),
            17 => Some(Self::Pointer),
            18 => Some(Self::Key),
            19 => Some(Self::Ime),
            20 => Some(Self::Transfer),
            21 => Some(Self::Item),
            22 => Some(Self::History),
            23 => Some(Self::PairsEnabled),
            24 => Some(Self::Atomic),
            25 => Some(Self::IntentMode),
            26 => Some(Self::Clipboard),
            27 => Some(Self::Tick),
            28 => Some(Self::Platform),
            29 => Some(Self::Listeners),
            30 => Some(Self::Reply),
            31 => Some(Self::Accessibility),
            32 => Some(Self::Resigned),
            33 => Some(Self::Changed),
            34 => Some(Self::Display),
            35 => Some(Self::Appearance),
            36 => Some(Self::Geometry),
            37 => Some(Self::Counters),
            38 => Some(Self::Latency),
            39 => Some(Self::Busy),
            _ => None,
        }
    }
}

#[repr(u32)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum OpenKind {
    Document = 0,
    Field = 1,
    ReadOnlyDocument = 2,
}

#[allow(dead_code)]
impl OpenKind {
    pub const fn from_u32(value: u32) -> Option<Self> {
        match value {
            0 => Some(Self::Document),
            1 => Some(Self::Field),
            2 => Some(Self::ReadOnlyDocument),
            _ => None,
        }
    }
}

#[repr(u32)]
pub enum UiEventFlags {
    HasEditEvents = 1,
}

#[allow(dead_code)]
impl UiEventFlags {
    pub const fn from_u32(value: u32) -> Option<Self> {
        match value {
            1 => Some(Self::HasEditEvents),
            _ => None,
        }
    }
    pub const fn in_mask(self, mask: u32) -> bool {
        mask & self as u32 != 0
    }
}
