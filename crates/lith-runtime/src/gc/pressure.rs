//! Pressure accounting never invokes a collection. Only allocation and idle may consume the latch.
use super::GcState;
use crate::{heap::Heap, object::{shared::SharedBlockId, table}};
use lith_abi::*;

#[inline(always)]
pub fn cycle_charge_kind(id: TypeId) -> bool {
    id.0 >= TYPE_FIRST_GENERATED.0
        || matches!(
            id,
            TYPE_OPAQUE | TYPE_CAPTURED_VALUE | TYPE_VALUE_ARRAY | TYPE_RECORD | TYPE_MAP | TYPE_SET
        )
}
impl GcState {
    #[inline(always)]
    pub fn pressure(&self) -> usize {
        self.cyclic_live_bytes.saturating_add(self.external_bytes)
    }
    #[inline(always)]
    fn added(&mut self, n: usize) {
        self.allocated_pressure = self.allocated_pressure.saturating_add(n);
        self.pressure_due |= self.pressure() >= self.policy.full_threshold;
    }
    #[inline(always)]
    pub fn resize_charge(&mut self, old: usize, new: usize) {
        self.cyclic_live_bytes = self.cyclic_live_bytes.saturating_sub(old).saturating_add(new);
        if new > old {
            self.added(new - old);
        }
    }
    pub fn external(&mut self, delta: i64) {
        self.external_bytes = self.external_bytes.saturating_add_signed(delta as isize);
        if delta > 0 {
            self.added(delta as usize);
        }
        if self.external_bytes == 0 {
            self.external_idles = 0;
        }
    }
}
impl Heap {
    pub(crate) unsafe fn storage_size(&self, p: *mut ObjectHeader) -> usize {
        if p.is_null() {
            0
        } else {
            self.allocator.allocation_size(p)
        }
    }
    /// Called only for initialized objects, on adoption, widening and before disposal.
    #[inline(always)]
    pub(crate) unsafe fn account_object(&mut self, p: *mut ObjectHeader, adding: bool) {
        let id = (*p).type_id();
        if id == TYPE_BYTES {
            let b = &*p.cast::<BytesObject>();
            let capacity = match &b.source {
                BytesSource::Shared(e) => {
                    let id = SharedBlockId::of(e);
                    if adding {
                        let refs = self.gc.shared_blocks.entry(id).or_default();
                        *refs += 1;
                        if *refs > 1 {
                            return;
                        }
                    } else {
                        let refs = self.gc.shared_blocks.get_mut(&id).expect("unbilled shared block");
                        *refs -= 1;
                        if *refs != 0 {
                            return;
                        }
                        self.gc.shared_blocks.remove(&id);
                    }
                    #[cfg(feature = "inspect")]
                    self.allocator.ids.shared_block(id, adding);
                    e.length
                }
                BytesSource::External(e) => e.length,
                BytesSource::Owned { capacity } => *capacity,
                BytesSource::Detached | BytesSource::Inline => return,
            } as i64;
            self.gc.external(if adding { capacity } else { -capacity });
        } else if cycle_charge_kind(id) || (id == TYPE_ASCII_STRING
            && (*p).type_and_flags & HF_LARGE_BLOCK != 0
            && (*p.cast::<StringHeader>()).length as usize >= crate::object::string::shared::MIN)
        {
            let extra = match id {
                TYPE_VALUE_ARRAY => self.storage_size((*p.cast::<ArrayObject<Value>>()).storage.0),
                TYPE_MAP | TYPE_SET | TYPE_RECORD => table::buffer_bytes(p.cast()),
                _ => 0,
            };
            let bytes = self.allocator.allocation_size(p) + extra;
            if adding {
                self.gc.resize_charge(0, bytes);
            } else {
                self.gc.resize_charge(bytes, 0);
            }
        }
    }
}
#[no_mangle]
pub unsafe extern "C" fn lithrt_gc_adjust_external_memory(iso: *mut lith_abi::Isolate, delta: i64) {
    (*iso.cast::<crate::isolate::Isolate>()).heap.gc.external(delta);
}
const _: LithrtGcAdjustExternalMemoryFn = lithrt_gc_adjust_external_memory;
