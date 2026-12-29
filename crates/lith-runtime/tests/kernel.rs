//! The kernel's invariants against a real runtime (an isolate session): they reach the kernel only through its public
//! surface, so `lith-core` is compiled once (the old harness `include!`d its source a second time).
mod assertions {
    include!("kernel/assertions.rs");
}
