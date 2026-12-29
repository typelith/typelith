# The kernel: the safe API over the runtime

The kernel is the one place that turns values and raw pointers of the runtime into safe Rust types: scopes, managed and pinned objects, strings, bytes, arrays, functions, promises and ports. The crate `lith` and the code of its macros use these types and contain no `unsafe`.

- A managed value lives as long as its scope; a pin keeps an object longer.
- The collector sees only the pins that are direct fields of a `#[lith::class]`. Keep TypeScript objects that can form cycles there, not in nested containers or closures.
- Only owned data that is `Send` crosses threads, through a port. A port keeps the program running until it is closed or unreferenced.
- A view of bytes checks its window at each use and keeps no pointer.

`cargo test --locked -p lith-runtime --features api-tests` tests it against the runtime.
