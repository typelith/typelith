// The same 1,000 blocks and cursor as main.ts, at the platform boundary.
// There is no JS runtime or T1 poller in this process. Leave the initial
// selection and marked-text batch queued until all queries have returned.
use lapis_edit::{
    geometry::monospace,
    rich::{Leaf, Point, SurfaceSelection},
    surface::{MainEditState, NS_NOT_FOUND},
    utf16,
};

#[test]
fn ime_queries_before_first_poll() {
    let leaves = (1..=1000)
        .map(|id| Leaf { id, block: id, text: Some(utf16(&"a".repeat(100))), line_break: false })
        .collect();
    let mut main = MainEditState::new();
    let id = main.open_surface(leaves, Default::default()).unwrap();
    main.activate(id);
    let p = Point { leaf: 952, offset: 31 };
    let start = 951 * 101 + 31;
    let (surface, core) = main.editable(id).unwrap();
    assert!(surface.select(core, 0, SurfaceSelection::Text { anchor: p, head: p }));
    main.set_marked_text(&utf16("ni"), 2, 0, NS_NOT_FOUND, 0);
    let (surface, core) = main.editable(id).unwrap();
    let text = core.text();
    assert_eq!(text.len(), 100000 + 999 + 2);
    surface.layout(core, monospace(&text, 8., 24., &[]));
    let before = main.surface.queries.get();
    for _ in 0..20 {
        assert!(main.has_marked_text());
        assert_eq!(main.marked_range(), (start, 2));
        assert_eq!(main.selected_range(), (start + 2, 0));
        assert_eq!(main.attributed_substring(start, 2), Some((utf16("ni"), (start, 2))));
        let (rect, range) = main.first_rect(start, 2).unwrap();
        assert_eq!(range, (start, 2));
        assert!(rect.w > 0. && rect.h > 0.);
    }
    assert_eq!(main.surface.queries.get() - before, 100);
    let (surface, core) = main.editable(id).unwrap();
    let batch = surface.poll(core).unwrap();
    assert_eq!(batch.mutations.len(), 1);
    assert_eq!(batch.mutations[0].leaf, p.leaf);
    assert_eq!(batch.mutations[0].insert, utf16("ni"));
    assert!(surface.poll(core).is_none());
}
