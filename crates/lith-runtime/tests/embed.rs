//! The embedding API as a C host sees it: include/lith_embed.h compiled by a C compiler (lith-core/tests/program/embed_host.c)
//! and linked by the names it declares.
use lith_abi::{IsolateReference, PortId};
use lith_core_test_program::embed_host;
use lith_runtime::isolate::{current, Isolate};
use std::{ffi::c_void, sync::Arc};

#[derive(Default)]
struct Observed {
    cloned: bool,
    posted: Option<PortId>,
    reference: Option<std::sync::Weak<lith_runtime::isolate::Reference>>,
}

unsafe extern "C" fn observe(ctx: *mut c_void, given: *mut IsolateReference, clone: *mut IsolateReference) {
    let observed = &mut *ctx.cast::<Observed>();
    let iso: &Isolate = &*current();
    observed.cloned = clone == given;
    observed.reference = Some(Arc::downgrade(&iso.reference));
    observed.posted = iso.reference.mailbox.pop().map(|message| message.port());
}

#[test]
fn a_c_host_runs_a_program_through_the_header() {
    let mut observed = Observed::default();
    let exit = unsafe { embed_host(observe, std::ptr::from_mut(&mut observed).cast()) };
    assert_eq!(exit, 42);
    assert!(observed.cloned);
    assert_eq!(observed.posted, Some(PortId(4)));
    assert_eq!(observed.reference.unwrap().strong_count(), 0, "the host's references and the isolate's are gone");
}
