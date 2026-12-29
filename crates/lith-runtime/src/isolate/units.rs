//! Type registration for JIT-loaded macro units.
//!
//! A macro unit is compiled without knowing the host program. Its generated types are numbered from
//! TYPE_FIRST_GENERATED in its own table; at load time the unit's initializer registers that table here and
//! relocates its id constants by `base - TYPE_FIRST_GENERATED`. The isolate then reads every type through a merged
//! ProgramInfo: the host's rows unchanged (ids, and so every object already on the heap, keep their meaning), then the
//! unit's rows. Class preorder ranges of the unit are shifted past the host's so `instanceof` across the two never
//! matches. The merged tables live as long as the isolate (objects of the unit's types may outlive any caller).
use super::Isolate;
use std::vec::Vec;
#[path = "../program.rs"]
mod program;
pub use program::ProgramHandle;
use core::{ptr, slice};
use lith_abi::*;

/// One registered unit: its name, the table it registered and the base id it got.
#[derive(PartialEq)]
pub(crate) struct Unit {
    name: Vec<u8>,
    types: *const TypeInfo,
    count: u32,
    base: TypeId,
    #[cfg(feature = "hot")]
    lineage: Vec<TypeId>,
}
// SAFETY: JIT metadata is immutable and committed units are never unloaded.
unsafe impl Send for Unit {}
unsafe impl Sync for Unit {}
/// Image registrations outside a proved main-only batch permanently block
/// same-program Worker spawn, even if the initializer rolls back.
#[derive(Default, PartialEq)]
enum Images {
    #[default]
    Root,
    RegisteringPrivate,
    Shared,
}

#[derive(Default)]
pub(crate) struct Units {
    images: Images,
}
impl Units {
    /// An unrestricted registration must never be cleared by a later private batch.
    #[cfg(all(any(unix, windows), any(feature = "hot", test)))]
    pub(crate) fn registering_private_images(&mut self, active: bool) {
        if self.images != Images::Shared {
            self.images = if active { Images::RegisteringPrivate } else { Images::Root };
        }
    }

    pub(crate) fn has_shared_images(&self) -> bool {
        self.images == Images::Shared
    }

}

/// Largest id the registration hands out: object headers keep 24 bits of type id.
const MAX_TYPES: u32 = TYPE_ID_MASK;
/// The compiler's preorder for a class outside the inheritance forest (-1).
const NOT_IN_TREE: u32 = u32::MAX;

/// # Safety
/// `iso` is the current isolate; `types` points at `count` rows obeying the ABI layout contract that stay valid and
/// unchanged for the isolate's lifetime (a committed JIT batch is never unloaded).
pub(crate) unsafe fn register(
    iso: &mut Isolate,
    name: &[u8],
    types: *const TypeInfo,
    count: u32,
) -> Option<TypeId> {
    register_rows(iso, name, types, count, #[cfg(feature = "hot")] &[])
}

// A frozen hierarchy lets us compress an entire predecessor chain into the
// original preorder interval. Both older and newer code keep their intervals,
// including tests against ancestors. No mutable class anchor is needed.
// formal/LithFormal/EngineHotReload/HotLayoutLens.lean `hot_instanceof_refines` proves that the interval test on rows
// registered this way is the dev `instanceof` predicate `hotInstanceOf` (formal/consumers.mjs anchors these lines).
unsafe fn register_rows(
    iso: &mut Isolate, name: &[u8], types: *const TypeInfo, count: u32,
    #[cfg(feature = "hot")] lineage: &[TypeId],
) -> Option<TypeId> {
    if types.is_null() || count == 0 {
        return None;
    }
    if let Some(u) = iso.heap.gc.types.units()
        .iter()
        .find(|u| {
            #[cfg(feature = "hot")]
            if u.lineage != lineage { return false; }
            u.types == types && u.count == count && u.name == name
        })
    {
        return Some(u.base);
    }
    let host = iso.heap.program();
    if host.is_null() {
        return None;
    }
    let host_info = &*host;
    let have = host_info.type_count;
    let total = have.checked_add(count)?;
    if have < TYPE_FIRST_GENERATED.0 || total > MAX_TYPES || host_info.types.is_null() {
        return None;
    }
    let in_tree = |t: &TypeInfo| t.kind == ObjectKind::Object && t.preorder != NOT_IN_TREE;
    // Classes outside the inheritance forest carry preorder = preorder_end = u32::MAX (never an instanceof match):
    // they neither bound the shift nor get shifted. The bound is kept in `units`, so only the new rows are read.
    let preorder_end = iso.heap.gc.types.preorder_end();
    let mut added: Vec<TypeInfo> = Vec::with_capacity(count as usize);
    let mut end = preorder_end;
    for t in slice::from_raw_parts(types, count as usize) {
        let mut row = ptr::read(t);
        #[cfg(feature = "hot")]
        if let Some(&prior) = lineage.get(added.len()).filter(|id| id.0 != 0) {
            // Strictly older registered rows only. Identity comes from the
            // compiler's DefKey, never a search by (possibly ambiguous) name.
            if prior.0 >= have || prior.0 < TYPE_FIRST_GENERATED.0 { return None; }
            let old = &*host_info.types.add(prior.0 as usize);
            if !in_tree(old) || row.kind != ObjectKind::Object || old.name.0.is_null() || row.name.0.is_null()
                || !crate::object::string::equals(old.name.0.cast(), row.name.0.cast()) { return None; }
            row.flags = old.flags;
            row.preorder = old.preorder;
            row.preorder_end = old.preorder_end;
            added.push(row);
            continue;
        }
        if in_tree(&row) {
            row.preorder = row.preorder.checked_add(preorder_end)?;
            row.preorder_end = row.preorder_end.checked_add(preorder_end)?;
            end = end.max(row.preorder_end);
        }
        added.push(row);
    }
    iso.heap.gc.types.append(Unit {
        name: name.to_vec(),
        types,
        count,
        base: TypeId(have),
        #[cfg(feature = "hot")] lineage: lineage.to_vec(),
    }, added, end);
    iso.heap.program = iso.heap.gc.types.info();
    iso.heap.native_names = None;
    Some(TypeId(have))
}

/// # Safety
/// Same live table contract as lithrt_types_register. The first n class
/// rows have a corresponding predecessor tid (zero for a newly added class).
#[cfg(feature = "hot")]
#[no_mangle]
pub unsafe extern "C" fn lith_hot_register(
    iso: *mut lith_abi::Isolate, name: *const u8, len: u32, types: *const TypeInfo,
    count: u32, prior: *const TypeId, n: u32,
) -> TypeId {
    if !super::owns(iso) || name.is_null() || prior.is_null() || n > count {
        return TypeId(0);
    }
    register_rows(&mut *iso.cast::<Isolate>(), slice::from_raw_parts(name, len as usize),
        types, count, slice::from_raw_parts(prior, n as usize)).unwrap_or(TypeId(0))
}

/// # Safety
/// The heap belongs to the active isolate. Reserved ids have no class interval.
#[cfg(feature = "hot")]
#[no_mangle]
pub unsafe extern "C" fn lith_hot_preorder(heap: *const crate::heap::Heap, tid: TypeId) -> u32 {
    let program = &*(*heap).program();
    if tid.0 >= program.type_count { return NOT_IN_TREE; }
    (*program.types.add(tid.0 as usize)).preorder
}

/// # Safety
/// The value is a live boxed operand from the supplied heap.
#[cfg(feature = "hot")]
#[no_mangle]
pub unsafe extern "C" fn lith_hot_instanceof(heap: *const crate::heap::Heap, v: Value, lo: u32, hi: u32) -> bool {
    if !v.is_heap_ref() { return false; }
    let pre = lith_hot_preorder(heap, (*(v.0 as *const ObjectHeader)).type_id());
    lo <= pre && pre < hi
}

/// Allocate a traced, immortal global segment on the compiler's current main isolate.
/// Returns the descriptor image index, or u32::MAX on failure.
#[no_mangle]
pub unsafe extern "C" fn lithrt_image_register(iso: *mut lith_abi::Isolate, globals_type: TypeId) -> u32 {
    if !super::owns(iso) { return u32::MAX; }
    let iso = &mut *iso.cast::<Isolate>();
    if iso.worker.is_some() || iso.entry != 0 { return u32::MAX; }
    let info = &*iso.heap.program();
    if globals_type.0 >= info.type_count || (*info.types.add(globals_type.0 as usize)).kind != ObjectKind::Globals {
        return u32::MAX;
    }
    let object = crate::object::slot::new(&mut iso.heap, globals_type, crate::gc::count::Birth::NoZct);
    if object.is_null() { return u32::MAX; }
    crate::gc::count::immortal(object);
    // The first registration moves the table off `globals_slots` (the single-image layout of Isolate::new) into the vector.
    if iso.image_slots.is_empty() {
        iso.image_slots.push(iso.globals_slots);
    }
    let index = iso.image_slots.len() as u32;
    if iso.units.images != Images::RegisteringPrivate {
        iso.units.images = Images::Shared;
    }
    iso.image_slots.push(object.add(1).cast::<Slot>());
    iso.images = iso.image_slots.as_ptr();
    index
}
const _: LithrtImageRegisterFn = lithrt_image_register;

#[no_mangle]
pub unsafe extern "C" fn lithrt_types_register(
    iso: *mut lith_abi::Isolate,
    name: *const u8,
    length: u32,
    types: *const TypeInfo,
    count: u32,
) -> TypeId {
    if !super::owns(iso) || (length != 0 && name.is_null()) {
        return TypeId(0);
    }
    let name = if length == 0 {
        &[][..]
    } else {
        slice::from_raw_parts(name, length as usize)
    };
    register(&mut *iso.cast::<Isolate>(), name, types, count).unwrap_or(TypeId(0))
}
const _: LithrtTypesRegisterFn = lithrt_types_register;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::isolate::{enter, leave};
    use crate::gc::count::Birth;
    use crate::object::slot;
    use crate::test_support::Program;

    /// A unit's generated types: a Globals row with one value slot and a class with two value slots
    fn unit_rows(kinds: &[SlotKind]) -> Vec<TypeInfo> {
        let row = |kind, slots: u32, preorder, preorder_end| TypeInfo {
            kind,
            flags: 0,
            slot_count: slots,
            slot_kinds: kinds.as_ptr(),
            name: ObjectPtr::null(),
            preorder,
            preorder_end,
            member_count: 0,
            static_count: 0,
            members: ptr::null(),
            statics: ptr::null(),
            function: ptr::null(),
            native_name: ObjectPtr::null(),
        };
        std::vec![
            row(ObjectKind::Globals, 1, 0, 0),
            row(ObjectKind::Object, 2, 0, 1),
            row(ObjectKind::Object, 2, NOT_IN_TREE, NOT_IN_TREE),
        ]
    }

    /// The production form of the dev `instanceof` predicate (formal HotLayoutLens.lean `hot_instanceof_refines`):
    /// a successor row registered with its predecessor takes the predecessor's interval, so the one live interval test
    /// answers the lineage in both directions, and a new class without a predecessor misses (the controls the formal
    /// canary used to run on the predicate alone).
    #[cfg(feature = "hot")]
    #[test]
    fn a_successor_row_inherits_its_predecessors_interval() {
        unsafe {
            let mut program = Program::new();
            let mut iso = Isolate::new(&*program.info, 0).unwrap();
            let raw = (&mut *iso as *mut Isolate).cast::<lith_abi::Isolate>();
            assert_eq!(enter(raw.cast()), STATUS_OK);
            let name = |iso: &mut Isolate, text: &str| {
                let p = crate::object::string::from_utf8(&mut iso.heap, text.as_bytes(), Birth::NoZct).cast::<ObjectHeader>();
                crate::gc::count::immortal(p);
                ObjectPtr::<StringHeader>::from_header(p)
            };
            // the host class C (tid 22) owns the preorder interval [1, 2)
            let c = name(&mut iso, "C");
            program._types[22].name = c;
            (program._types[22].preorder, program._types[22].preorder_end) = (1, 2);
            let kinds = [SlotKind::Value, SlotKind::Value];
            let mut rows = unit_rows(&kinds);
            rows.remove(0);
            rows[0].name = name(&mut iso, "C");
            rows[1].name = name(&mut iso, "D");
            rows[1].preorder = 0;
            rows[1].preorder_end = 1;
            let prior = [TypeId(22), TypeId(0)];
            let base = lith_hot_register(raw, b"p1".as_ptr(), 2, rows.as_ptr(), 2, prior.as_ptr(), 2);
            assert_ne!(base, TypeId(0));
            let (successor, fresh) = (base, TypeId(base.0 + 1));
            let heap = &iso.heap as *const crate::heap::Heap;
            assert_eq!((lith_hot_preorder(heap, successor), lith_hot_preorder(heap, TypeId(22))), (1, 1));
            assert!(lith_hot_preorder(heap, fresh) >= 2, "a class without a predecessor gets a new place");
            let object = |iso: &mut Isolate, tid: TypeId| {
                let p = slot::new(&mut iso.heap, tid, Birth::NoZct);
                crate::gc::count::immortal(p);
                Value(p as u64)
            };
            let (old, new, other) = (object(&mut iso, TypeId(22)), object(&mut iso, successor), object(&mut iso, fresh));
            let heap = &iso.heap as *const crate::heap::Heap;
            let end = (*(*(*heap).program()).types.add(successor.0 as usize)).preorder_end;
            assert!(lith_hot_instanceof(heap, new, 1, 2), "a successor instance is an instance of the old class");
            assert!(lith_hot_instanceof(heap, old, 1, end), "an old instance is an instance of the successor class");
            assert!(!lith_hot_instanceof(heap, other, 1, 2), "an unrelated new class misses");
            assert!(!lith_hot_instanceof(heap, VAL_UNDEFINED, 1, 2));
            // a predecessor must be an older registered class row
            let late = [TypeId(base.0 + 5), TypeId(0)];
            assert_eq!(lith_hot_register(raw, b"p2".as_ptr(), 2, rows.as_ptr(), 2, late.as_ptr(), 2), TypeId(0));
            // dedup key must include lineage: same (name, types, count) with same lineage deduplicates, different lineage registers fresh
            assert_eq!(lith_hot_register(raw, b"p1".as_ptr(), 2, rows.as_ptr(), 2, prior.as_ptr(), 2), base);
            let no_prior = [TypeId(0), TypeId(0)];
            let base2 = lith_hot_register(raw, b"p1".as_ptr(), 2, rows.as_ptr(), 2, no_prior.as_ptr(), 2);
            assert_ne!(base2, TypeId(0));
            assert_ne!(base2, base, "register_rows dedup key must include lineage");
            assert!(lith_hot_preorder(&iso.heap, base2) >= 2, "re-registration without predecessor gets a new preorder");
            assert_eq!(leave(raw.cast()), STATUS_OK);
        }
    }

    #[cfg(unix)]
    #[test]
    fn private_image_exemption_does_not_clear_a_shared_image() {
        unsafe {
            let program = Program::new();
            let mut iso = Isolate::new(&*program.info, 0).unwrap();
            let raw = (&mut *iso as *mut Isolate).cast::<lith_abi::Isolate>();
            assert_eq!(enter(raw.cast()), STATUS_OK);
            iso.units.registering_private_images(true);
            assert_eq!(lithrt_image_register(raw, TypeId(21)), 1);
            iso.units.registering_private_images(false);
            assert!(!iso.units.has_shared_images());
            assert_eq!(lithrt_image_register(raw, TypeId(21)), 2);
            assert!(iso.units.has_shared_images());
            iso.units.registering_private_images(true);
            assert!(iso.units.has_shared_images());
            iso.units.registering_private_images(false);
            assert!(iso.units.has_shared_images());
            assert_eq!(leave(raw.cast()), STATUS_OK);
        }
    }

    #[test]
    fn image_globals_are_owned_by_the_current_isolate() {
        unsafe {
            let program = Program::new();
            let mut a = Isolate::new(&*program.info, 0).unwrap();
            let b = Isolate::new(&*program.info, 0).unwrap();
            let raw = (&mut *a as *mut Isolate).cast::<lith_abi::Isolate>();
            assert_eq!(lithrt_image_register(raw, TypeId(21)), u32::MAX);
            assert_eq!(enter(raw.cast()), STATUS_OK);
            assert_eq!(*a.images, a.globals_slots);
            // One image needs no table of its own (no allocation): `images` points at the `globals_slots` field
            assert_eq!(a.images, ptr::addr_of!(a.globals_slots));
            assert_eq!(a.image_slots.capacity(), 0);
            let index = lithrt_image_register(raw, TypeId(21));
            assert_eq!(index, 1);
            assert_eq!(a.image_slots.len(), 2);
            assert_eq!(*a.images, a.globals_slots, "image zero stays the isolate's own globals");
            let macro_slots = *a.images.add(index as usize);
            assert_ne!(macro_slots, a.globals_slots);
            macro_slots.write(Slot { value: VAL_TRUE });
            assert_eq!((*a.globals_slots).value, VAL_UNDEFINED);
            assert_eq!((*b.globals_slots).value, VAL_UNDEFINED);
            assert_eq!(b.image_slots.capacity(), 0);
            assert_eq!(b.images, ptr::addr_of!(b.globals_slots));
            assert_eq!(lithrt_image_register(raw, TypeId(0)), u32::MAX);
            assert_eq!(leave(raw.cast()), STATUS_OK);
        }
    }

    /// 200 patches that each register new types keep the row storage linear in the rows added (the old design
    /// copied the whole table into a new merged table every time), and an earlier program still reads its rows.
    #[test]
    fn two_hundred_registrations_store_rows_linearly() {
        unsafe {
            let program = Program::new();
            let kinds = [SlotKind::Value, SlotKind::Value];
            let tables: Vec<Vec<TypeInfo>> = (0..200).map(|_| unit_rows(&kinds)).collect();
            let mut iso = Isolate::new(&*program.info, 0).unwrap();
            let host = program.info.type_count;
            let mut first_program = None;
            for (n, rows) in tables.iter().enumerate() {
                let name = std::format!("u{n}");
                let base = register(&mut iso, name.as_bytes(), rows.as_ptr(), 3).unwrap();
                assert_eq!(base, TypeId(host + 3 * n as u32));
                if n == 0 {
                    first_program = Some(iso.heap.gc.types.clone());
                }
            }
            let total = host as usize + 600;
            let first = first_program.unwrap();
            assert!(first.is_layout_prefix_of(&iso.heap.gc.types));
            assert!(!iso.heap.gc.types.is_layout_prefix_of(&first));
            assert!(iso.heap.gc.types.reserved_rows() + first.reserved_rows() <= 4 * total);
            assert_eq!((*iso.heap.program()).type_count as usize, total);
            let old = &*first.info();
            assert_eq!(old.type_count, host + 3);
            assert_eq!((*old.types.add(host as usize)).kind, ObjectKind::Globals);
        }
    }

    #[test]
    fn a_worker_shares_the_parents_units_to_the_same_ids() {
        unsafe {
            let program = Program::new();
            let kinds = [SlotKind::Value, SlotKind::Value];
            let (first, second) = (unit_rows(&kinds), unit_rows(&kinds));
            let mut parent = Isolate::new(&*program.info, 0).unwrap();
            let a = register(&mut parent, b"a", first.as_ptr(), 3).unwrap();
            let b = register(&mut parent, b"b", second.as_ptr(), 3).unwrap();
            assert_eq!(parent.heap.gc.types.units().len(), 2);
            let mut child = Isolate::new_with_handle(parent.heap.gc.types.clone(), 0).unwrap();
            assert_eq!(child.heap.program(), parent.heap.program());
            assert_eq!((*child.heap.program()).type_count, (*parent.heap.program()).type_count);
            assert_eq!(register(&mut child, b"a", first.as_ptr(), 3), Some(a));
            assert_eq!(register(&mut child, b"b", second.as_ptr(), 3), Some(b));
            let plain = Isolate::new(&*program.info, 0).unwrap();
            assert!(plain.heap.gc.types.is_layout_prefix_of(&child.heap.gc.types));
            assert_eq!((*plain.heap.program()).type_count, program.info.type_count);
            // Matching final units cannot erase divergent earlier rows.
            let mut other = plain;
            assert_eq!(register(&mut other, b"a", second.as_ptr(), 3), Some(a));
            assert_eq!(register(&mut other, b"b", second.as_ptr(), 3), Some(b));
            assert!(!other.heap.gc.types.is_layout_prefix_of(&child.heap.gc.types));
        }
    }

    #[test]
    fn registers_by_name_after_the_host_types_and_relocates_preorders() {
        unsafe {
            let program = Program::new();
            let mut iso = Isolate::new(&*program.info, 0).unwrap();
            let ip = &mut *iso as *mut Isolate;
            let kinds = [SlotKind::Value, SlotKind::Value];
            let rows = unit_rows(&kinds);
            let host_count = program.info.type_count;
            let name = b"pkg";
            let raw = ip.cast::<lith_abi::Isolate>();
            // only on the current isolate
            assert_eq!(lithrt_types_register(raw, name.as_ptr(), 3, rows.as_ptr(), 3), TypeId(0));
            assert_eq!(enter(ip), STATUS_OK);
            let base = lithrt_types_register(raw, name.as_ptr(), 3, rows.as_ptr(), 3);
            assert_eq!(base, TypeId(host_count));
            // the same name and table again: the same base, nothing added
            assert_eq!(lithrt_types_register(raw, name.as_ptr(), 3, rows.as_ptr(), 3), base);
            let merged = &*iso.heap.program();
            assert_eq!(merged.type_count, host_count + 3);
            assert_eq!(merged.layout_hash, program.info.layout_hash);
            assert_eq!(merged.entries, program.info.entries);
            // host rows unchanged, unit rows after them; the class's preorder range moved past the host's
            let host_class = &*merged.types.add(22);
            assert_eq!(host_class.kind, ObjectKind::Object);
            let class = &*merged.types.add((base.0 + 1) as usize);
            let host_end = (0..host_count)
                .map(|i| &*program.info.types.add(i as usize))
                .filter(|t| t.kind == ObjectKind::Object)
                .map(|t| t.preorder_end)
                .max()
                .unwrap();
            assert_eq!((class.preorder, class.preorder_end), (host_end, host_end + 1));
            let outside = &*merged.types.add((base.0 + 2) as usize);
            assert_eq!(outside.preorder, NOT_IN_TREE);
            // the unit's Globals type is allocatable and traced through the merged table (the GC's table recompiled)
            let g = slot::new(&mut iso.heap, base, Birth::NoZct);
            assert!(!g.is_null());
            assert_eq!((*g).type_id(), base);
            assert_eq!(g.add(1).cast::<Value>().read(), VAL_UNDEFINED);
            let o = slot::new(&mut iso.heap, TypeId(base.0 + 1), Birth::NoZct);
            assert!(!o.is_null());
            // another table under the same name is a new unit with its own base
            let again = unit_rows(&kinds);
            let second = lithrt_types_register(raw, name.as_ptr(), 3, again.as_ptr(), 3);
            assert_eq!(second, TypeId(host_count + 3));
            assert_eq!((*iso.heap.program()).type_count, host_count + 6);
            // empty and bad requests
            assert_eq!(lithrt_types_register(raw, name.as_ptr(), 3, rows.as_ptr(), 0), TypeId(0));
            assert_eq!(lithrt_types_register(raw, name.as_ptr(), 3, ptr::null(), 1), TypeId(0));
            assert!(ProgramHandle::root(&*program.info).is_layout_prefix_of(&iso.heap.gc.types));
            assert_eq!(leave(ip), STATUS_OK);
        }
    }
}
