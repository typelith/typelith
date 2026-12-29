//! A snapshot owns its merged ABI rows and their compiled slot layouts together.
//! The root and pointers inside rows obey the loader lifetime contract. Workers
//! share the snapshot. Only a registration with outstanding readers forks it.
use super::Unit;
use crate::{gc::trace::Layouts, heap::Heap};
use lith_abi::*;
use std::{ptr, slice, sync::Arc, vec::Vec};

#[derive(Clone, Default)]
pub struct ProgramHandle(Option<Arc<ProgramImage>>);

struct ProgramImage {
    root: *const ProgramInfo,
    merged: Option<ProgramInfo>,
    rows: Vec<TypeInfo>,
    units: Vec<Arc<Unit>>,
    end: u32,
    layouts: Layouts,
}

// SAFETY: published images are immutable. Registered code and its constants
// stay resident. The root loader waits for its worker tree before unloading.
unsafe impl Send for ProgramImage {}
unsafe impl Sync for ProgramImage {}

impl ProgramHandle {
    pub(crate) const EMPTY: Self = Self(None);

    pub(crate) unsafe fn root(root: *const ProgramInfo) -> Self {
        if root.is_null() { return Self::EMPTY; }
        Self(Some(Arc::new(ProgramImage {
            root, merged: None, rows: Vec::new(), units: Vec::new(), end: 0,
            layouts: Layouts::compile(root),
        })))
    }

    pub fn new(heap: &Heap) -> Self { heap.gc.types.clone() }

    pub(crate) fn info(&self) -> *const ProgramInfo {
        self.0.as_ref().map_or(ptr::null(), |p| p.merged.as_ref().map_or(p.root, ptr::from_ref))
    }

    pub(crate) fn is_null(&self) -> bool { self.0.is_none() }

    pub(super) fn units(&self) -> &[Arc<Unit>] {
        self.0.as_ref().map_or(&[], |p| &p.units)
    }

    pub(super) unsafe fn preorder_end(&self) -> u32 {
        let p = self.0.as_ref().unwrap();
        if p.merged.is_some() { return p.end; }
        let root = &*p.root;
        slice::from_raw_parts(root.types, root.type_count as usize).iter()
            .filter(|t| t.preorder != u32::MAX).map(|t| t.preorder_end).max().unwrap_or(0)
    }

    /// A shared last unit proves the entire inherited prefix in constant time.
    /// Independent registrations must agree on every unit, including lineage.
    pub(crate) fn is_layout_prefix_of(&self, target: &Self) -> bool {
        let Some(src) = &self.0 else { return true };
        let Some(dst) = &target.0 else { return false };
        if src.root != dst.root { return false; }
        let Some(last) = src.units.last() else { return true };
        dst.units.get(src.units.len() - 1).is_some_and(|u| Arc::ptr_eq(u, last))
            || dst.units.starts_with(&src.units)
    }

    pub(crate) fn layouts(&self) -> &Layouts {
        static EMPTY: Layouts = Layouts::new();
        self.0.as_ref().map_or(&EMPTY, |p| &p.layouts)
    }

    pub(crate) fn dense_slots(&self, id: TypeId) -> Option<core::ops::Range<u32>> {
        self.layouts().dense_slots(id)
    }

    pub(super) unsafe fn append(&mut self, unit: Unit, added: Vec<TypeInfo>, end: u32) {
        let image = self.0.as_mut().unwrap();
        if Arc::get_mut(image).is_none() {
            let old = image.merged.as_ref().unwrap_or(&*image.root);
            *image = Arc::new(ProgramImage {
                root: image.root, units: image.units.clone(), merged: None,
                layouts: image.layouts.clone(), end,
                rows: slice::from_raw_parts(old.types, old.type_count as usize).iter()
                    .map(|t| ptr::read(t)).collect(),
            });
        }
        let p = Arc::get_mut(image).unwrap();
        let root = &*p.root;
        if p.rows.is_empty() {
            p.rows.extend(slice::from_raw_parts(root.types, root.type_count as usize).iter().map(|t| ptr::read(t)));
        }
        p.rows.extend(added);
        p.units.push(Arc::new(unit));
        p.end = end;
        let info = ProgramInfo { types: p.rows.as_ptr(), type_count: p.rows.len() as u32, ..ptr::read(root) };
        p.layouts.extend(&info);
        p.merged = Some(info);
    }
}

#[cfg(test)]
impl ProgramHandle {
    pub(super) fn reserved_rows(&self) -> usize { self.0.as_ref().unwrap().rows.capacity() }
}

#[test]
fn last_envelope_releases_worker_image() {
    use crate::{detached::clone::clone_value, gc::count::Birth, isolate::{messaging::Envelope, Isolate}, object::slot, test_support::Program};
    unsafe {
        let program = Program::new();
        let mut child = Isolate::new(&*program.info, 0).unwrap();
        let row = &program._types[22];
        let ty = super::register(&mut child, b"dynamic", row, 1).unwrap();
        let object = slot::new(&mut child.heap, ty, Birth::Normal);
        let payload = clone_value(&mut child.heap, Value(object as u64), &[]).unwrap();
        let weak = Arc::downgrade(child.heap.gc.types.0.as_ref().unwrap());
        let envelope = Envelope::take(Message {
            port: MESSAGE_PORT, status: STATUS_OK, payload: Payload::Detached(payload.into_handle()),
        });
        drop(child);
        assert_eq!(weak.strong_count(), 1);
        drop(envelope);
        assert_eq!(weak.strong_count(), 0);
    }
}
