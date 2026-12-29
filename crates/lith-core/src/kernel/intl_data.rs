//! The Intl data package linked into a program. The compiler generates it with crates/lith-intl-datagen from the `lith.locales` of package.json and
//! the Intl feature groups of the entries the program uses (`intl` of the manifest rows); the program root (`intlDataDefs` in
//! packages/compiler/src/emit/runtime/m5-native-app.ts) defines:
//!
//! ```text
//! lith_intl_data:      bytes of the data package (empty for programs without Intl)
//! lith_intl_data_len:  u64, byte count
//! ```
//!
//! Only `crates/lith-intl-rt/src/lib.rs` reads it (and hands it to lith-intl to parse). Every native program defines the symbols.

extern "C" {
    static lith_intl_data: u8;
    static lith_intl_data_len: u64;
}

/// Bytes of the data package (valid for the whole life of the program)
pub fn intl_data() -> &'static [u8] {
    // SAFETY: the program root defines both symbols: `lith_intl_data` starts `lith_intl_data_len` read-only bytes (.rodata, unchanged while running).
    unsafe {
        let len = lith_intl_data_len as usize;
        if len == 0 {
            return &[];
        }
        std::slice::from_raw_parts(std::ptr::addr_of!(lith_intl_data), len)
    }
}
