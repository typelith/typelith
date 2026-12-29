// Used by the ABI build script and by the host proc macros. The target
// crate selects the format at expansion time, never the proc macro host.
pub fn sections(escaped: &str) -> (String, String, String) {
    let emit = |section: &str| format!(".pushsection {section}\n.ascii \"{escaped}\"\n.popsection");
    (
        // `%` rather than `@`: on 32-bit Arm `@` starts a comment (Embedded32).
        emit(".lith_manifest,\"e\",%progbits"),
        emit("__LITH,__manifest,regular,debug"),
        emit(".lith_m,\"yn\""), // IMAGE_SCN_LNK_REMOVE, no load
    )
}
