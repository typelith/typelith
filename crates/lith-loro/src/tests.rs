use super::*;
use serde_json::json;

#[test]
fn upstream_snapshot_marks_utf16_and_history() -> lith::Result<()> {
    let a = Document::new();
    let id = a.text_root("body");
    a.text_insert(&id, 0, "中👩‍💻文")?;
    a.mark(&id, 1, 6, "strong", "{}")?;
    assert!(a.commit());
    let at = a.frontiers();
    let upstream = LoroDoc::new();
    upstream.import(&a.snapshot()?).unwrap();
    assert_eq!(upstream.get_text("body").to_string(), "中👩‍💻文");
    assert_eq!(serde_json::from_str::<serde_json::Value>(&a.text_delta(&id)?).unwrap(),
        json!([{"insert":"中"},{"insert":"👩‍💻","attributes":{"strong":{}}},{"insert":"文"}]));
    a.unmark(&id, 1, 6, "strong")?;
    a.text_delete(&id, 1, 5)?;
    a.commit();
    let latest = a.version();
    a.checkout(&at)?;
    assert!(a.text_insert(&id, 0, "!").is_err());
    assert_eq!(a.text_length(&id)?, 7);
    a.attach()?;
    assert_eq!(a.text_content(&id)?, "中文");
    a.restore(&at)?;
    a.commit();
    assert_ne!(a.version(), latest);
    assert_eq!(a.text_content(&id)?, "中👩‍💻文");
    assert!(a.ingest(&[0, 1]).is_err());
    Ok(())
}

#[test]
fn concurrent_nested_text_and_metadata() -> lith::Result<()> {
    let a = Document::new();
    let b = Document::new();
    let root = a.map_root("doc");
    let list = a.ensure_list(&root, "children")?;
    let para = a.insert_map(&list, 0)?;
    let content = a.ensure_list(&para, "children")?;
    let id = a.insert_text(&content, 0)?;
    a.text_insert(&id, 0, "ab")?;
    a.commit();
    let base = a.version();
    b.ingest(&a.snapshot()?)?;
    a.text_insert(&id, 1, "甲")?;
    b.text_insert(&id, 1, "乙")?;
    b.map_set(&para, "level", "2")?;
    a.commit();
    b.commit();
    let da = a.updates(&base)?;
    let db = b.updates(&base)?;
    assert_eq!(a.ingest(&db)?, 1);
    assert_eq!(b.ingest(&da)?, 1);
    assert_eq!(b.ingest(&da)?, 0);
    assert_eq!(a.text_content(&id)?, b.text_content(&id)?);
    assert_eq!(a.text_length(&id)?, 4);
    assert_eq!(a.map_get(&para, "level")?.as_deref(), Some("2"));
    assert_eq!(b.map_child(&root, "children")?, list);
    assert_eq!(b.list_child(&list, 0)?, para);
    Ok(())
}

#[test]
fn tree_and_list() -> lith::Result<()> {
    let d = Document::new();
    let tree = d.tree_root("outline");
    let p = d.tree_create(&tree, "")?;
    let c = d.tree_create(&tree, &p)?;
    d.map_set(&d.tree_meta(&tree, &c)?, "title", "\"正文\"")?;
    assert!(d.tree_move(&tree, &p, &c).is_err());
    d.tree_move(&tree, &c, "")?;
    d.tree_delete(&tree, &p)?;
    assert!(d.tree_value(&tree)?.contains("正文"));
    let list = d.list_root("tags");
    d.list_insert(&list, 0, "true")?;
    assert_eq!(d.list_get(&list, 0)?.as_deref(), Some("true"));
    d.list_delete(&list, 0, 1)?;
    assert_eq!(d.list_length(&list)?, 0);
    Ok(())
}

#[test]
fn an_import_says_whether_the_version_moved_and_whether_some_of_it_waits() -> lith::Result<()> {
    const MOVED: u32 = 1;
    const WAITS: u32 = 2;
    let (a, b, other) = (Document::new(), Document::new(), Document::new());
    let id = a.text_root("body");
    a.text_insert(&id, 0, "一")?;
    a.commit();
    let (first, from) = (a.snapshot()?, a.version());
    a.text_insert(&id, 1, "二")?;
    a.commit();
    let second = a.updates(&from)?;
    assert_eq!(b.ingest(&second)?, WAITS);
    assert_eq!(b.ingest(&first)?, MOVED);
    assert_eq!(b.text_content(&b.text_root("body"))?, "一二");
    assert_eq!(b.ingest(&first)?, 0);
    // a peer's own change applies beside one that waits for what this document has not seen
    let note = other.text_root("note");
    other.text_insert(&note, 0, "三")?;
    other.commit();
    a.ingest(&other.snapshot()?)?;
    let c = Document::new();
    assert_eq!(c.ingest(&a.updates(&from)?)?, MOVED | WAITS);
    Ok(())
}
