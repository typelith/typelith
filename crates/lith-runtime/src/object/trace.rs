//! Hooks for the collector's CompiledTrace. These functions never decrement children;
//! visitors own counting policy, while dispose owns only private allocations.
use super::*;
use crate::gc::trace::Visitor;
/// Returns true when this object kind was handled (including leaf objects).
pub unsafe fn trace<V: Visitor>(object: *mut ObjectHeader, visitor: &mut V) -> bool {
    match (*object).type_id() {
        TYPE_BYTES | TYPE_BIGINT => true,
        TYPE_MAP | TYPE_SET | TYPE_RECORD => {
            let t = object.cast::<TableObject>();
            // A deleted entry holds VAL_HOLE / VAL_UNDEFINED: no edges to skip.
            for i in 0..(*t).length {
                let e = (*t).entries.add(i as usize);
                visitor.visit(ptr::addr_of_mut!((*e).key));
                visitor.visit(ptr::addr_of_mut!((*e).value));
            }
            true
        }
        _ => false,
    }
}
/// Returns true for builtin kinds handled here. Generated slot objects own nothing outside their traced slots.
pub unsafe fn dispose(object: *mut ObjectHeader) -> bool {
    match (*object).type_id() {
        TYPE_BYTES => {
            bytes::dispose(object.cast());
            true
        }
        TYPE_MAP | TYPE_SET | TYPE_RECORD => {
            table::dispose(object.cast());
            true
        }
        TYPE_BIGINT => true,
        _ => false,
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    struct Count(usize);
    unsafe impl Visitor for Count {
        unsafe fn visit(&mut self, slot: *mut Value) {
            if (*slot).is_heap_ref() {
                self.0 += 1;
            }
        }
    }
    #[test]
    fn table_tombstones_skip_edges() {
        unsafe {
            let mut h = Heap::detached();
            let t = table::new(&mut h, TYPE_MAP, Birth::Normal);
            let s = string::from_ascii(&mut h, b"kk", Birth::Normal); // a heap string (one unit is resident)
            let v = Value::from_ptr(s);
            table::set(&mut h, t, v, v);
            table::set(&mut h, t, VAL_NULL, v);
            table::delete(&mut h, t, VAL_NULL);
            let mut visitor = Count(0);
            assert!(trace(t.cast(), &mut visitor));
            assert_eq!(visitor.0, 2);
            table::clear(&mut h, t);
            assert!(dispose(t.cast()));
            assert_eq!((*s).header.ref_count, 0);
        }
    }
}
