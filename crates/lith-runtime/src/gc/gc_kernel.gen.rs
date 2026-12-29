// lith-formal sha256 4a6fd2ef5532b6857a0a889463c97ed1a8c85813f00eb3ad5620dd0231119a9a
#![forbid(unsafe_code)]

// Generated from LithFormal/EngineGc/Transitions.lean
#[inline(always)]
pub fn held_enabled(registry: bool, _target: bool, _pending: bool) -> bool {
    registry
}

// Generated from LithFormal/EngineGc/Transitions.lean
#[inline(always)]
pub fn weak_enabled(table: bool, key: bool) -> bool {
    if table { key } else { false }
}

// Generated from LithFormal/EngineGc/Transitions.lean
#[inline(always)]
pub fn subtract_weak(count: u64) -> Option<u64> {
    (count).checked_sub(1u64)
}

// Generated from LithFormal/EngineGc/Transitions.lean
#[inline(always)]
pub fn weak_drop(table: bool, key: bool) -> u32 {
    if weak_enabled(table, key) { 0u32 } else { 1u32 }
}

// Generated from LithFormal/EngineGc/Transitions.lean
#[inline(always)]
pub fn requeue(live: bool, counted: bool, _saved: u64, updated: u64) -> bool {
    if updated == 0u64 { if live { counted } else { false } } else { false }
}

// Generated from LithFormal/EngineGc/Transitions.lean
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Decision { Keep, Fire, Cancel }

// Generated from LithFormal/EngineGc/Transitions.lean
#[inline(always)]
pub fn classify_finalizer(registry: bool, target: bool, pending: bool) -> Decision {
    if registry { if pending { Decision::Keep } else { if target { Decision::Keep } else { Decision::Fire } } } else { Decision::Cancel }
}

// Generated from LithFormal/EngineGc/Header.lean
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Ticket { pub base: usize, pub generation: u64 }

// Generated from LithFormal/EngineGc/Header.lean
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Allocation { pub base: usize, pub generation: u64, pub occupied: bool, pub managed: bool }

// Generated from LithFormal/EngineGc/Header.lean
#[inline(always)]
pub fn valid_candidate(ticket: Ticket, current: Allocation) -> bool {
    if (current).occupied { if (current).managed { if (ticket).base == (current).base { if (ticket).generation == (current).generation { true } else { false } } else { false } } else { false } } else { false }
}

// Generated from LithFormal/EngineGc/Header.lean
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Header { pub is_static: bool, pub rc: u64, pub in_zct: bool }

// Generated from LithFormal/EngineGc/Header.lean
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Cascade { pub next: Header, pub enqueue: bool, pub keep: bool }

// Generated from LithFormal/EngineGc/Header.lean
#[inline(always)]
pub fn step_cascade_child(h: Header, rooted: bool) -> Cascade {
    if (h).is_static { Cascade { next: h, enqueue: false, keep: false } } else { if (h).rc == 0u64 { Cascade { next: h, enqueue: false, keep: false } } else { { let zero = if (h).rc == 1u64 { true } else { false }; Cascade { next: Header { is_static: false, rc: ((h).rc).saturating_sub(1u64), in_zct: if zero { false } else { (h).in_zct } }, enqueue: if rooted { false } else { zero }, keep: if rooted { zero } else { false } } } } }
}

// Generated from LithFormal/EngineGc/Header.lean
#[inline(always)]
pub fn step_zct_sweep(h: Header, rooted: bool) -> Cascade {
    if (h).is_static { Cascade { next: h, enqueue: false, keep: false } } else { if (h).in_zct { { let cleared = Header { is_static: false, rc: (h).rc, in_zct: false }; if (h).rc == 0u64 { if rooted { Cascade { next: cleared, enqueue: false, keep: true } } else { Cascade { next: cleared, enqueue: true, keep: false } } } else { Cascade { next: cleared, enqueue: false, keep: false } } } } else { Cascade { next: h, enqueue: false, keep: false } } }
}

// Generated from LithFormal/EngineGc/Header.lean
#[inline(always)]
pub fn initial_root(ext: u64, saved: u64, stack: bool, zct: bool) -> bool {
    if ext == 0u64 { if zct { true } else { if saved == 0u64 { stack } else { false } } } else { true }
}

// Generated from LithFormal/EngineGc/Workspace.lean
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Ephemeron { pub table: u32, pub key: u32, pub value: u32 }

// Generated from LithFormal/EngineGc/Workspace.lean
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Finalizer { pub registry: u32, pub target: u32, pub held: u32, pub pending: bool }
