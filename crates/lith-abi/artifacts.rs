// Build-script helper; never included in the ABI library.
fn layout_json(hash: u64, width: &str, rows: abi::LayoutRows) -> String {
    use std::fmt::Write;
    let mut text = format!("{{\n  \"schema\": 1,\n  \"target\": {:?},\n  \"pointerWidth\": {width},\n  \"layoutHash\": \"{hash:016x}\",\n  \"layoutSymbol\": \"lith_layout_v{hash:016x}\",\n  \"layouts\": {{\n", env::var("TARGET").unwrap());
    for (i, (name, size, align, fields, dst)) in rows.iter().enumerate() {
        if i != 0 {
            text.push_str(",\n");
        }
        write!(
            text,
            "    {name:?}: {{\"size\": {size}, \"align\": {align}, \"dst\": {dst}, \"fields\": {{"
        )
        .unwrap();
        for (j, (field, offset)) in fields.iter().enumerate() {
            if j != 0 {
                text.push_str(", ");
            }
            write!(text, "{field:?}: {offset}").unwrap();
        }
        text.push_str("}}");
    }
    text.push_str("\n  }\n}\n");
    text
}
