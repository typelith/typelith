//! Managed interface of accessibility: TS's semantic core sends the changed records each frame
//! (`a11ySetSemantics`); after layout `a11yCommit` adds geometry, assembles an AccessKit `TreeUpdate` and hands it to the compositor-side adapter host (`crate::a11y`).
//! Announcements (`a11yAnnounce`) are queued after the update of the same frame; a screen reader's SetValue takes its value by the target and record number of kind 22.
//! Headless (`LITH_UI_A11Y=1`, tests), the same updates are also applied to an `accesskit_consumer` copy and `a11yDump` writes the tree a screen reader sees, to compare with TS's snapshot;
//! `LITH_UI_DEBUG=a11y-dump=<path>` writes a snapshot with screen boxes to a file after each commit.
use super::LapisCompositor;
use crate::transport::Transport;
use crate::ui::semantics::{Record, Geometry, Mirror, Semantics};

/// Accessibility state on the UI worker.
#[derive(Default)]
pub(crate) struct A11y {
    pub(super) sem: Option<Semantics>,
    mirror: Option<Mirror>,
    /// For headless tests: announcements sent (`polite:` / `assertive:` prefix, one per line).
    announced: Vec<String>,
    dump_path: Option<String>,
}

/// UI worker (T1) geometry: scroll and anchor positions from the presented snapshot (same as UiHitTree in `hit_test.rs`).
pub(super) struct Presented<'a> {
    pub(super) transport: Option<&'a Transport>,
    pub(super) edit: &'a super::edit::EditHost,
}

impl Geometry for Presented<'_> {
    fn scroll(&self, h: i64) -> [f64; 2] {
        self.transport
            .and_then(|t| t.presented_node(h))
            .map(|p| [f64::from(p.scrollX), f64::from(p.scrollY)])
            .unwrap_or([0.0; 2])
    }
    fn viewport_height(&self, ui: &crate::ui::tree::Ui, h: i64) -> f64 {
        crate::ui::scroll::viewport(ui, h, 1, self.transport)
    }
    fn presented(&self, h: i64) -> Option<[f64; 2]> {
        self.transport
            .and_then(|t| t.presented_node(h))
            .filter(|p| p.flags & 1 != 0)
            .map(|p| [f64::from(p.x), f64::from(p.y)])
    }
    fn shift(&self, by: [u32; 2]) -> [f64; 2] {
        crate::ui::moves::shift(self.transport, by)
    }
    fn text(&self, h: i64) -> Option<crate::ui::semantics_text::FieldText> {
        self.edit.a11y_text(h)
    }
    fn text_key(&self, h: i64) -> Option<(u64, u64, u32, u32, usize)> {
        self.edit.a11y_key(h)
    }
}

fn entry(what: &str) {
    // TS entry points must not run inside an adapter callback (where Platform Main is the UI worker thread that would be re-entry).
    lapis_host::a11y::check_not_in_callback(what);
}

#[cfg_attr(feature = "rt", lith::methods)]
impl LapisCompositor {
    /// Whether to maintain the semantic tree: a screen reader activated the adapter (macOS first query), a client of the inspector reads it, or `LITH_UI_A11Y=1`. TS asks in each frame (one locked read) and drops its own records when nobody does.
    #[lith::fast]
    pub fn a11y_wanted(&mut self) -> bool {
        let _scope = self.enter_host();
        entry("a11yWanted");
        let host = crate::a11y::host();
        let wanted = host.wanted();
        if !wanted && self.a11y.sem.take().is_some() { host.forget(); }
        wanted
    }
    /// Tests and tools: turn on as a screen reader's first query does (full update next frame).
    #[lith::fast]
    pub fn a11y_enable(&mut self) {
        let _scope = self.enter_host();
        entry("a11yEnable");
        lapis_host::a11y::A11yHost::activate(&*crate::a11y::host());
    }
    /// End of frame (after layout, before scene generation): add geometry, assemble the update, hand it to the host. Returns whether an update was sent. `now`: this frame's time (ms).
    #[lith::fast]
    pub fn a11y_commit(&mut self, now: f64) -> bool {
        let _scope = self.enter_host();
        entry("a11yCommit");
        let Some(sem) = self.a11y.sem.as_mut() else { return false };
        let host = crate::a11y::host();
        if host.take_need_full() {
            sem.force_full();
        }
        let geo = Presented { transport: self.session.as_ref().and_then(|s| s.read_transport().ok()), edit: &self.edit };
        let layout_dirty = !self.ui.removed().is_empty() || self.ui.dirty().iter().any(|&h| {
            !self.ui.valid(h) || self.ui.dirty_flags(h) & !crate::ui::tree::D_PAINT != 0
        });
        if sem.follow(&self.ui, &geo, now) {
            if let Some(session) = &self.session { session.request_frame(); }
        }
        let Some(out) = sem.assemble(&self.ui, &geo, self.ui.screen_scale(), layout_dirty) else { return false };
        if let Some(m) = self.a11y.mirror.as_mut() {
            m.apply(out.update.clone());
            if let Some(path) = &self.a11y.dump_path {
                let _ = std::fs::write(path, m.snapshot(true));
            }
        }
        host.push(out);
        lapis_host::a11y::wake();
        true
    }
    /// One announcement: handed to the platform (macOS system announcement) after the updates already submitted.
    pub fn a11y_announce(&mut self, text: &str, assertive: bool) {
        let _scope = self.enter_host();
        entry("a11yAnnounce");
        if self.a11y.mirror.is_some() {
            self.a11y.announced.push(format!("{}: {text}", if assertive { "assertive" } else { "polite" }));
        }
        crate::a11y::host().announce(text.to_owned(), assertive);
        lapis_host::a11y::wake();
    }
    /// Expired notifications return undefined; an empty string is still a valid clear operation.
    pub fn a11y_take_set_value(&mut self, handle: f64, ticket: f64) -> Option<String> {
        let _scope = self.enter_host();
        entry("a11yTakeSetValue");
        crate::a11y::host().take_set_value(handle as u64, ticket)
    }
    /// Snapshot of the headless copy (the tree a screen reader sees; with screen boxes when `geometry`); empty string without a copy.
    pub fn a11y_dump(&self, geometry: bool) -> String {
        self.a11y.mirror.as_ref().map(|m| m.snapshot(geometry)).unwrap_or_default()
    }
    /// Test: enable the headless copy (later updates apply to it; an already sent full update is not in it, so call this before activation).
    #[lith::fast]
    pub fn a11y_mirror(&mut self, on: bool) {
        self.a11y.mirror = on.then(Mirror::default);
    }
    /// Test: take the announcements sent (one per line, `polite: …` / `assertive: …`).
    pub fn a11y_announced(&mut self) -> String {
        std::mem::take(&mut self.a11y.announced).join("\n")
    }
}


impl LapisCompositor {
    pub(super) fn apply_semantics(&mut self, full: bool, root: i64, focus: i64, removed: Vec<i64>, records: Vec<Record>) {
        let _scope = self.enter_host();
        entry("a11ySetSemantics");
        if self.a11y.dump_path.is_none() {
            self.a11y.dump_path = lapis_host::debug::words().value("a11y-dump=").map(String::from);
            if self.a11y.dump_path.is_some() || std::env::var_os("LITH_UI_A11Y").is_some_and(|v| v == "1") {
                self.a11y.mirror.get_or_insert_with(Mirror::default);
            }
        }
        self.a11y.sem.get_or_insert_with(Semantics::new).apply(full, root, focus, &removed, records);
    }
}

#[cfg(test)]
#[path = "a11y_tests.rs"]
mod tests;
