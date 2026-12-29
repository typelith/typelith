//! STA text store. The sink may request another lock synchronously from
//! OnLockGranted. No RefCell borrow crosses a COM or edit callback.
use super::*;
use crate::text_edit::{TextInputHandler, TsfEdit};
use std::cell::RefCell;
use std::ops::Range;
use std::sync::Arc;
use windows::Win32::System::Com::{IDataObject, FORMATETC};
use windows::Win32::System::Ole::{CONNECT_E_ADVISELIMIT, CONNECT_E_NOCONNECTION};
use windows_core::{PCWSTR, PWSTR};

#[derive(Default)]
struct Snapshot {
    text: Vec<u16>,
    selection: ((u64, u64), bool),
}

impl Snapshot {
    fn read(h: &dyn TextInputHandler) -> Self {
        Self {
            text: h
                .substring(0, i32::MAX as u64)
                .map(|s| s.0)
                .unwrap_or_default(),
            selection: (h.selected_range(), h.selection_backward()),
        }
    }
}

#[derive(Default)]
pub(super) struct State {
    pub hwnd: HWND,
    owner: u64,
    pub scale: Cell<f64>,
    pub sid: Cell<u64>,
    pub composing: Cell<bool>,
    sink: RefCell<Option<ITextStoreACPSink>>,
    mask: Cell<u32>,
    lock: Cell<u32>,
    pending: Cell<u32>,
    snapshot: RefCell<Snapshot>,
    /// The text the sink works with while it has the lock. The application's threads do not stop for the lock.
    held: RefCell<Option<Vec<u16>>>,
    #[cfg(test)]
    before_write: Cell<Option<Box<dyn FnOnce()>>>,
}

impl State {
    pub fn new(hwnd: HWND) -> Self {
        Self {
            hwnd,
            owner: crate::session::current().id,
            scale: Cell::new(1.0),
            ..Default::default()
        }
    }
    fn editor(&self) -> Result<Arc<dyn TextInputHandler>> {
        if crate::session::current().id != self.owner {
            return Err(TS_E_NOSELECTION.into());
        }
        let h = crate::text_edit::handler();
        if !crate::edit_route::wants_ime(h.as_deref()) {
            return Err(TS_E_READONLY.into());
        }
        h.filter(|h| self.sid.get() != 0 && h.active_session() == self.sid.get())
            .ok_or_else(|| TS_E_NOSELECTION.into())
    }

    fn access(&self, write: bool) -> Result<Arc<dyn TextInputHandler>> {
        let required = if write {
            TS_LF_READWRITE.0
        } else {
            TS_LF_READ.0
        };
        if self.lock.get() & required != required {
            return Err(TS_E_NOLOCK.into());
        }
        self.editor()
    }

    fn len(&self, h: &dyn TextInputHandler) -> usize {
        match &*self.held.borrow() {
            Some(t) => t.len(),
            None => h.text_len() as usize,
        }
    }
    fn splits_pair_in_handler(h: &dyn TextInputHandler, len: usize, pos: usize) -> bool {
        if pos == 0 || pos >= len {
            return false;
        }
        h.substring((pos - 1) as u64, 2).is_some_and(|(t, _)| {
            t.len() == 2 && (0xd800..=0xdbff).contains(&t[0]) && (0xdc00..=0xdfff).contains(&t[1])
        })
    }
    fn range_in_handler(h: &dyn TextInputHandler, start: i32, end: i32, write: bool) -> Option<Range<usize>> {
        let len = h.text_len() as usize;
        let start = usize::try_from(start).ok()?;
        let end = if !write && end == -1 { len } else { usize::try_from(end).ok()? };
        if start > end || end > len {
            return None;
        }
        if write && (Self::splits_pair_in_handler(h, len, start) || Self::splits_pair_in_handler(h, len, end)) {
            return None;
        }
        Some(start..end)
    }
    /// Where the sink's range is in the field now.
    fn actual(&self, h: &dyn TextInputHandler, r: Range<usize>) -> Result<Range<usize>> {
        match &*self.held.borrow() {
            Some(t) => crate::acp::follow(t, &Snapshot::read(h).text, r).ok_or(TS_E_INVALIDPOS.into()),
            None => Ok(r),
        }
    }
    fn write_range(&self, h: &dyn TextInputHandler, a: i32, b: i32) -> Result<(Vec<u16>, Range<usize>, Range<usize>)> {
        let now = Snapshot::read(h).text;
        let held = self.held.borrow();
        let from = held.as_deref().unwrap_or(&now);
        let at = crate::acp::range(from, a, b, true).ok_or(TS_E_INVALIDPOS)?;
        let r = crate::acp::follow(from, &now, at.clone()).ok_or(TS_E_INVALIDPOS)?;
        drop(held);
        #[cfg(test)]
        if let Some(f) = self.before_write.take() { f(); }
        Ok((now, at, r))
    }
    /// Where a range of the field is for the sink.
    fn known(&self, h: &dyn TextInputHandler, (a, n): (u64, u64)) -> Option<(i32, i32)> {
        if a > i32::MAX as u64 { return None; }
        let r = a as usize..a.checked_add(n)? as usize;
        let r = match &*self.held.borrow() {
            Some(t) => crate::acp::follow(&Snapshot::read(h).text, t, r)?,
            None => r,
        };
        Some((i32::try_from(r.start).ok()?, i32::try_from(r.end).ok()?))
    }

    pub fn sync(&self) {
        if self.lock.get() != 0 {
            return;
        }
        let new = self
            .editor()
            .map(|h| Snapshot::read(&*h))
            .unwrap_or_default();
        let change = crate::acp::delta(&self.snapshot.borrow().text, &new.text);
        let selection = self.snapshot.borrow().selection != new.selection;
        self.snapshot.replace(new);
        let Some(sink) = self.sink.borrow().clone() else {
            return;
        };
        let mask = self.mask.get();
        // SAFETY: the cloned STA sink outlives each synchronous notification.
        unsafe {
            if let Some((start, old, end)) = change.filter(|_| mask & TS_AS_TEXT_CHANGE != 0) {
                let _ = sink.OnTextChange(
                    TS_ST_NONE,
                    &TS_TEXTCHANGE {
                        acpStart: start,
                        acpOldEnd: old,
                        acpNewEnd: end,
                    },
                );
            }
            if selection && mask & TS_AS_SEL_CHANGE != 0 {
                let _ = sink.OnSelectionChange();
            }
            if mask & TS_AS_LAYOUT_CHANGE != 0 {
                let _ = sink.OnLayoutChange(TS_LC_CHANGE, 1);
            }
        }
    }

    pub fn status_changed(&self) {
        if self.mask.get() & TS_AS_STATUS_CHANGE != 0 {
            let sink = self.sink.borrow().clone();
            if let Some(sink) = sink {
                unsafe {
                    let _ = sink.OnStatusChange(TS_SD_READONLY);
                }
            }
        }
    }

    pub fn disconnect(&self) {
        self.sid.set(0);
        self.sink.take();
    }

    fn screen(&self, x: f64, y: f64, w: f64, h: f64) -> RECT {
        let s = self.scale.get();
        let mut p = windows_sys::Win32::Foundation::POINT { x: 0, y: 0 };
        // SAFETY: pump-owned HWND and stack point.
        unsafe {
            windows_sys::Win32::Graphics::Gdi::ClientToScreen(self.hwnd.0, &mut p);
        }
        RECT {
            left: p.x.saturating_add((x * s).floor() as i32),
            top: p.y.saturating_add((y * s).floor() as i32),
            right: p.x.saturating_add(((x + w) * s).ceil() as i32),
            bottom: p.y.saturating_add(((y + h) * s).ceil() as i32),
        }
    }
}

#[implement(
    ITextStoreACP,
    ITfContextOwnerCompositionSink,
    ITfUIElementSink,
    ITfTextEditSink,
    Agile = false
)]
pub(super) struct Store(pub Rc<State>);

impl ITfUIElementSink_Impl for Store_Impl {
    fn BeginUIElement(&self, _: u32, show: *mut BOOL) -> Result<()> {
        // Let the TIP render its own candidate list.
        unsafe {
            show.as_mut().ok_or(E_POINTER)?.0 = 1;
        }
        Ok(())
    }
    fn UpdateUIElement(&self, _: u32) -> Result<()> {
        Ok(())
    }
    fn EndUIElement(&self, _: u32) -> Result<()> {
        Ok(())
    }
}

impl ITfContextOwnerCompositionSink_Impl for Store_Impl {
    fn OnStartComposition(&self, view: Ref<ITfCompositionView>) -> Result<BOOL> {
        let Ok(h) = self.0.editor() else {
            return Ok(false.into());
        };
        if self.0.composing.replace(true) {
            return Ok(false.into());
        }
        // Reconversion starts over existing text. No replacement until the TIP writes.
        if let Ok((a, n)) = unsafe { view.ok()?.GetRange() }.and_then(|r| extent(&r)) {
            if let Some(r) = self.0.actual(&*h, a as usize..(a + n) as usize).ok().filter(|r| !r.is_empty()) {
                h.mark_existing(r.start as u64, r.len() as u64);
            }
        }
        Ok(true.into())
    }
    fn OnUpdateComposition(
        &self,
        view: Ref<ITfCompositionView>,
        next: Ref<ITfRange>,
    ) -> Result<()> {
        let h = self.0.editor()?;
        let range = match next.cloned() {
            Some(r) => r,
            None => unsafe { view.ok()?.GetRange()? },
        };
        let (a, n) = extent(&range)?;
        let r = self.0.actual(&*h, a as usize..(a + n) as usize)?;
        if h.marked_range() != (r.start as u64, r.len() as u64) && !h.resize_preedit(r.start as u32, r.end as u32) {
            return Err(TS_E_INVALIDPOS.into());
        }
        Ok(())
    }
    fn OnEndComposition(&self, _: Ref<ITfCompositionView>) -> Result<()> {
        if self.0.composing.replace(false) {
            if let Ok(h) = self.0.editor() {
                h.unmark_text();
            }
        }
        Ok(())
    }
}

pub(super) fn extent(range: &ITfRange) -> Result<(i32, i32)> {
    let (mut a, mut n) = (0, 0);
    unsafe {
        range.cast::<ITfRangeACP>()?.GetExtent(&mut a, &mut n)?;
    }
    if a < 0 || n < 0 || a.checked_add(n).is_none() {
        return Err(TS_E_INVALIDPOS.into());
    }
    Ok((a, n))
}

// All raw buffers below are borrowed for the duration of a TSF call. COM
// supplies capacities in UTF-16 units or struct counts, never byte counts.
impl ITextStoreACP_Impl for Store_Impl {
    fn AdviseSink(&self, iid: *const GUID, unknown: Ref<IUnknown>, mask: u32) -> Result<()> {
        if unsafe { iid.as_ref() } != Some(&ITextStoreACPSink::IID) {
            return Err(E_INVALIDARG.into());
        }
        let sink = unknown.ok()?.cast::<ITextStoreACPSink>()?;
        if self
            .0
            .sink
            .borrow()
            .as_ref()
            .is_some_and(|old| old != &sink)
        {
            return Err(CONNECT_E_ADVISELIMIT.into());
        }
        self.0.sink.replace(Some(sink));
        self.0.mask.set(mask);
        Ok(())
    }
    fn UnadviseSink(&self, unknown: Ref<IUnknown>) -> Result<()> {
        let sink = unknown.ok()?.cast::<ITextStoreACPSink>()?;
        if self.0.sink.borrow().as_ref() != Some(&sink) {
            return Err(CONNECT_E_NOCONNECTION.into());
        }
        self.0.sink.take();
        Ok(())
    }
    fn RequestLock(&self, flags: u32) -> Result<HRESULT> {
        let sink = self.0.sink.borrow().clone().ok_or(E_UNEXPECTED)?;
        if flags & TS_LF_READ.0 == 0 {
            return Err(E_INVALIDARG.into());
        }
        if self.0.lock.get() != 0 {
            if flags & TS_LF_SYNC != 0 {
                return Ok(TS_E_SYNCHRONOUS);
            }
            self.0.pending.set(self.0.pending.get() | flags);
            return Ok(TS_S_ASYNC);
        }
        let mut grant = flags;
        let mut first = None;
        while grant != 0 {
            self.0.held.replace(self.0.editor().ok().map(|h| Snapshot::read(&*h).text));
            self.0.lock.set(grant);
            let result = unsafe { sink.OnLockGranted(TEXT_STORE_LOCK_FLAGS(grant)) };
            self.0.lock.set(0);
            let held = self.0.held.take();
            first.get_or_insert(result.map_or_else(|e| e.code(), |_| S_OK));
            // The sink knows its own edits. `sync` tells it of those another thread made meanwhile.
            if grant & TS_LF_READWRITE.0 == TS_LF_READWRITE.0 {
                if let (Ok(h), Some(text)) = (self.0.editor(), held) {
                    let mut now = Snapshot::read(&*h);
                    now.selection.0 = crate::acp::selection(&now.text, &text, now.selection.0);
                    now.text = text;
                    self.0.snapshot.replace(now);
                }
            }
            grant = self.0.pending.replace(0);
        }
        Ok(first.unwrap_or(E_UNEXPECTED))
    }
    fn GetStatus(&self) -> Result<TS_STATUS> {
        Ok(TS_STATUS {
            dwDynamicFlags: if self.0.editor().is_ok() {
                0
            } else {
                TS_SD_READONLY
            },
            dwStaticFlags: TS_SS_NOHIDDENTEXT,
        })
    }
    fn QueryInsert(&self, a: i32, b: i32, _: u32, start: *mut i32, end: *mut i32) -> Result<()> {
        let h = self.0.editor()?;
        let valid = match &*self.0.held.borrow() {
            Some(t) => crate::acp::range(t, a, b, true),
            None => State::range_in_handler(&*h, a, b, true),
        };
        valid.ok_or(TS_E_INVALIDPOS)?;
        unsafe {
            *start.as_mut().ok_or(E_POINTER)? = a;
            *end.as_mut().ok_or(E_POINTER)? = b;
        }
        Ok(())
    }
    fn GetSelection(
        &self,
        index: u32,
        count: u32,
        out: *mut TS_SELECTION_ACP,
        fetched: *mut u32,
    ) -> Result<()> {
        let h = self.0.access(false)?;
        let (start, end) = self.0.known(&*h, h.selected_range()).ok_or(TS_E_NOSELECTION)?;
        unsafe {
            *fetched.as_mut().ok_or(E_POINTER)? = 0;
            if count != 0 && matches!(index, 0 | TS_DEFAULT_SELECTION) {
                *out.as_mut().ok_or(E_POINTER)? = TS_SELECTION_ACP {
                    acpStart: start,
                    acpEnd: end,
                    style: TS_SELECTIONSTYLE {
                        ase: if h.selection_backward() { TS_AE_START } else { TS_AE_END },
                        fInterimChar: false.into(),
                    },
                };
                *fetched = 1;
            }
        }
        Ok(())
    }
    fn SetSelection(&self, count: u32, input: *const TS_SELECTION_ACP) -> Result<()> {
        let h = self.0.access(true)?;
        if count != 1 {
            return Err(E_INVALIDARG.into());
        }
        let s = unsafe { input.as_ref() }.ok_or(E_POINTER)?;
        if self.0.held.borrow().is_none() {
            let r = State::range_in_handler(&*h, s.acpStart, s.acpEnd, true).ok_or(TS_E_INVALIDPOS)?;
            let rev = h.text_revision();
            #[cfg(test)]
            if let Some(f) = self.0.before_write.take() {
                f();
            }
            let (a, b) = if s.style.ase == TS_AE_START { (r.end, r.start) } else { (r.start, r.end) };
            if h.active_session() != self.0.sid.get() || h.text_revision() != rev || !h.set_selected_range(a as u64, b as u64) {
                return Err(TS_E_NOSELECTION.into());
            }
            return Ok(());
        }
        let (now, _, r) = self.0.write_range(&*h, s.acpStart, s.acpEnd)?;
        let (a, b) = if s.style.ase == TS_AE_START { (r.end, r.start) } else { (r.start, r.end) };
        if !h.tsf_write(self.0.sid.get(), &now, a as u32, b as u32, TsfEdit::Select) {
            return Err(TS_E_NOSELECTION.into());
        }
        Ok(())
    }
    fn GetText(
        &self,
        a: i32,
        b: i32,
        buf: PWSTR,
        cap: u32,
        got: *mut u32,
        runs: *mut TS_RUNINFO,
        nruns: u32,
        count: *mut u32,
        next: *mut i32,
    ) -> Result<()> {
        let h = self.0.access(false)?;
        let text = match &*self.0.held.borrow() {
            Some(t) => {
                let mut r = crate::acp::range(t, a, b, false).ok_or(TS_E_INVALIDPOS)?;
                if cap > 0 {
                    r.end = r.end.min(r.start.saturating_add(cap as usize));
                }
                t[r].to_vec()
            }
            None => {
                let mut r = State::range_in_handler(&*h, a, b, false).ok_or(TS_E_INVALIDPOS)?;
                if cap > 0 {
                    r.end = r.end.min(r.start.saturating_add(cap as usize));
                }
                if r.is_empty() {
                    Vec::new()
                } else {
                    h.substring(r.start as u64, r.len() as u64).map(|s| s.0).unwrap_or_default()
                }
            }
        };
        let n = text.len();
        if cap > 0 && (buf.is_null() || got.is_null())
            || nruns > 0 && (runs.is_null() || count.is_null())
        {
            return Err(E_POINTER.into());
        }
        unsafe {
            if let Some(p) = got.as_mut() {
                *p = if cap > 0 { n as u32 } else { 0 };
            }
            if cap > 0 && n > 0 {
                std::ptr::copy_nonoverlapping(text.as_ptr(), buf.0, n);
            }
            if let Some(p) = count.as_mut() {
                *p = u32::from(nruns > 0 && n > 0);
            }
            if nruns > 0 && n > 0 {
                *runs = TS_RUNINFO {
                    uCount: n as u32,
                    r#type: TS_RT_PLAIN,
                };
            }
            if let Some(p) = next.as_mut() {
                *p = a + n as i32;
            }
        }
        Ok(())
    }
    fn SetText(&self, _: u32, a: i32, b: i32, buf: &PCWSTR, n: u32) -> Result<TS_TEXTCHANGE> {
        let h = self.0.access(true)?;
        let (now, at, r) = self.0.write_range(&*h, a, b)?;
        if n > i32::MAX as u32 || n > 0 && buf.is_null() {
            return Err(E_INVALIDARG.into());
        }
        let text = if n == 0 {
            &[]
        } else {
            unsafe { std::slice::from_raw_parts(buf.0, n as usize) }
        };
        let edit = if self.0.composing.get() { TsfEdit::Preedit(text) } else { TsfEdit::Insert(text) };
        if !h.tsf_write(self.0.sid.get(), &now, r.start as u32, r.end as u32, edit) {
            return Err(TS_E_NOSELECTION.into());
        }
        let after = Snapshot::read(&*h).text;
        let mut held = self.0.held.borrow_mut();
        let (a, b, end) = crate::acp::wrote(held.as_mut().unwrap_or(&mut now.clone()), at, &now, &after, r);
        Ok(TS_TEXTCHANGE { acpStart: a, acpOldEnd: b, acpNewEnd: end })
    }
    fn InsertTextAtSelection(
        &self,
        flags: u32,
        text: &PCWSTR,
        n: u32,
        start: *mut i32,
        end: *mut i32,
        change: *mut TS_TEXTCHANGE,
    ) -> Result<()> {
        let query = flags & TS_IAS_QUERYONLY != 0;
        let h = self.0.access(!query)?;
        let (mut a, b) = self.0.known(&*h, h.selected_range()).ok_or(TS_E_NOSELECTION)?;
        let mut last = b;
        if !query {
            let out = unsafe { change.as_mut() }.ok_or(E_POINTER)?;
            *out = self.SetText(0, a, b, text, n)?;
            a = out.acpStart;
            last = out.acpNewEnd;
        }
        if flags & TS_IAS_NOQUERY == 0 {
            unsafe {
                *start.as_mut().ok_or(E_POINTER)? = a;
                *end.as_mut().ok_or(E_POINTER)? = last;
            }
        }
        Ok(())
    }
    fn GetEndACP(&self) -> Result<i32> {
        Ok(self.0.len(&*self.0.access(false)?) as i32)
    }
    fn GetActiveView(&self) -> Result<u32> {
        Ok(1)
    }
    fn GetWnd(&self, _: u32) -> Result<HWND> {
        Ok(self.0.hwnd)
    }
    fn GetACPFromPoint(&self, _: u32, p: *const POINT, _: u32) -> Result<i32> {
        let h = self.0.access(false)?;
        let p = unsafe { p.as_ref() }.ok_or(E_POINTER)?;
        let origin = self.0.screen(0., 0., 0., 0.);
        let s = self.0.scale.get();
        let at = h.character_index((p.x as f64 - origin.left as f64) / s, (p.y as f64 - origin.top as f64) / s);
        self.0.known(&*h, (at, 0)).map(|r| r.0).ok_or(TS_E_INVALIDPOINT.into())
    }
    fn GetTextExt(&self, _: u32, a: i32, b: i32, out: *mut RECT, clipped: *mut BOOL) -> Result<()> {
        let h = self.0.access(false)?;
        if a < 0 || b < a {
            return Err(TS_E_INVALIDPOS.into());
        }
        let r = self.0.actual(&*h, a as usize..b as usize)?;
        let ([x, y, w, height], actual) = h
            .first_rect(r.start as u64, r.len() as u64)
            .ok_or(TS_E_NOLAYOUT)?;
        unsafe {
            *out.as_mut().ok_or(E_POINTER)? = self.0.screen(x, y, w, height);
            *clipped.as_mut().ok_or(E_POINTER)? = (actual.1 != (b - a) as u64).into();
        }
        Ok(())
    }
    fn GetScreenExt(&self, _: u32) -> Result<RECT> {
        let [x, y, w, h] = self.0.editor()?.visible_rect().ok_or(TS_E_NOLAYOUT)?;
        Ok(self.0.screen(x, y, w, h))
    }

    // Plain text only. No OLE objects or application-owned format attributes.
    fn GetFormattedText(&self, _: i32, _: i32) -> Result<IDataObject> {
        Err(E_NOTIMPL.into())
    }
    fn GetEmbedded(&self, _: i32, _: *const GUID, _: *const GUID) -> Result<IUnknown> {
        Err(TS_E_NOOBJECT.into())
    }
    fn QueryInsertEmbedded(&self, _: *const GUID, _: *const FORMATETC) -> Result<BOOL> {
        Ok(false.into())
    }
    fn InsertEmbedded(&self, _: u32, _: i32, _: i32, _: Ref<IDataObject>) -> Result<TS_TEXTCHANGE> {
        Err(TS_E_FORMAT.into())
    }
    fn InsertEmbeddedAtSelection(
        &self,
        _: u32,
        _: Ref<IDataObject>,
        _: *mut i32,
        _: *mut i32,
        _: *mut TS_TEXTCHANGE,
    ) -> Result<()> {
        Err(TS_E_FORMAT.into())
    }
    fn RequestSupportedAttrs(&self, _: u32, _: u32, _: *const GUID) -> Result<()> {
        Ok(())
    }
    fn RequestAttrsAtPosition(&self, _: i32, _: u32, _: *const GUID, _: u32) -> Result<()> {
        Ok(())
    }
    fn RequestAttrsTransitioningAtPosition(
        &self,
        _: i32,
        _: u32,
        _: *const GUID,
        _: u32,
    ) -> Result<()> {
        Ok(())
    }
    fn FindNextAttrTransition(
        &self,
        _: i32,
        halt: i32,
        _: u32,
        _: *const GUID,
        _: u32,
        next: *mut i32,
        found: *mut BOOL,
        offset: *mut i32,
    ) -> Result<()> {
        unsafe {
            *next.as_mut().ok_or(E_POINTER)? = halt;
            *found.as_mut().ok_or(E_POINTER)? = false.into();
            *offset.as_mut().ok_or(E_POINTER)? = 0;
        }
        Ok(())
    }
    fn RetrieveRequestedAttrs(&self, _: u32, _: *mut TS_ATTRVAL, fetched: *mut u32) -> Result<()> {
        unsafe {
            *fetched.as_mut().ok_or(E_POINTER)? = 0;
        }
        Ok(())
    }
}

impl ITfTextEditSink_Impl for Store_Impl {
    fn OnEndEdit(
        &self,
        context: Ref<ITfContext>,
        cookie: u32,
        _: Ref<ITfEditRecord>,
    ) -> Result<()> {
        if !self.0.composing.get() {
            return Ok(());
        }
        let h = self.0.editor()?;
        let Some((a, b)) = self.0.known(&*h, h.marked_range()).filter(|(a, b)| a < b) else {
            return Ok(());
        };
        let clauses =
            unsafe { attributes(context.ok()?, cookie, a, b - a) }.unwrap_or_default();
        // An empty attribute set also clears the previous conversion highlight.
        h.style_preedit(&clauses);
        Ok(())
    }
}

// SAFETY: use only inside OnEndEdit with its read cookie and context.
unsafe fn attributes(
    context: &ITfContext,
    cookie: u32,
    start: i32,
    len: i32,
) -> Result<Vec<(u32, u32, lapis_edit::core::ClauseStyle)>> {
    use lapis_edit::core::ClauseStyle;
    let region = context.GetStart(cookie)?;
    region.cast::<ITfRangeACP>()?.SetExtent(start, len)?;
    let prop = context.GetProperty(&GUID_PROP_ATTRIBUTE)?;
    let mut ranges = None;
    prop.EnumRanges(cookie, &mut ranges, &region)?;
    let ranges = ranges.ok_or(E_UNEXPECTED)?;
    let categories: ITfCategoryMgr =
        CoCreateInstance(&CLSID_TF_CategoryMgr, None, CLSCTX_INPROC_SERVER)?;
    let display: ITfDisplayAttributeMgr =
        CoCreateInstance(&CLSID_TF_DisplayAttributeMgr, None, CLSCTX_INPROC_SERVER)?;
    let mut clauses = Vec::new();
    loop {
        let mut batch = [None];
        let mut count = 0;
        ranges.Next(&mut batch, &mut count)?;
        let Some(r) = batch[0].take() else { break };
        let (a, n) = extent(&r)?;
        let lo = (a - start).max(0);
        let hi = (a + n - start).min(len);
        if lo >= hi {
            continue;
        }
        // A clause whose attribute cannot be read is plain; the others keep theirs.
        let style = attribute(&prop, cookie, &r, &categories, &display).unwrap_or(ClauseStyle::Raw);
        clauses.push((lo as u32, hi as u32, style));
    }
    Ok(clauses)
}

// SAFETY: as `attributes`; `r` is one of its ranges.
unsafe fn attribute(
    prop: &ITfProperty,
    cookie: u32,
    r: &ITfRange,
    categories: &ITfCategoryMgr,
    display: &ITfDisplayAttributeMgr,
) -> Result<lapis_edit::core::ClauseStyle> {
    use lapis_edit::core::ClauseStyle;
    let atom = i32::try_from(&prop.GetValue(cookie, r)?)?;
    let guid = categories.GetGUID(atom as u32)?;
    let mut info = None;
    let mut owner = GUID::zeroed();
    display.GetDisplayAttributeInfo(&guid, &mut info, &mut owner)?;
    let mut attr = TF_DISPLAYATTRIBUTE::default();
    info.ok_or(E_UNEXPECTED)?.GetAttributeInfo(&mut attr)?;
    Ok(match attr.bAttr {
        TF_ATTR_TARGET_CONVERTED | TF_ATTR_TARGET_NOTCONVERTED => ClauseStyle::TargetConverted,
        TF_ATTR_CONVERTED | TF_ATTR_FIXEDCONVERTED => ClauseStyle::Converted,
        _ => ClauseStyle::Raw,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::edit_t0_test::{in_session, utf16, Real};

    #[test]
    fn local_acp_reconversion_is_scoped_to_the_owner() {
        let a = Real::new("a👍🏽東京b", &[], false);
        let b = Real::new("other", &[], false);
        in_session(&a, |_| {
            let state = Rc::new(State::new(HWND::default()));
            assert_eq!(state.scale.get(), 1.);
            state.sid.set(a.active_session());
            state.lock.set(TS_LF_READWRITE.0);
            state.composing.set(true);
            let store: ITextStoreACP = Store(state.clone()).into();
            assert!(a.mark_existing(1, 6));
            // SAFETY: all calls remain on the creating thread, buffers live through SetText.
            unsafe {
                store.SetText(0, 5, 6, &utf16("新宿")).unwrap();
                assert_eq!(a.marked_range(), (1, 7));
                in_session(&b, |_| {
                    assert_eq!(store.GetEndACP().unwrap_err().code(), TS_E_NOSELECTION);
                    assert_eq!(b.text(), "other");
                });
                store.SetText(0, 7, 8, &[]).unwrap();
                assert_eq!(a.marked_range(), (1, 6));
                let rev = a.text_revision();
                a.style_preedit(&[(0, 4, lapis_edit::core::ClauseStyle::Converted)]);
                assert_eq!(a.text_revision(), rev);
                a.unmark_text();
                assert_eq!(a.text(), "a👍🏽新宿b");
                assert!(a.intent(Some(lapis_edit::keymap::EditIntent::Undo)));
                assert_eq!(a.text(), "a👍🏽東京b");
                state.disconnect();
                assert_eq!(store.GetEndACP().unwrap_err().code(), TS_E_NOSELECTION);
            }
        });
    }

    #[test]
    fn a_lock_keeps_its_positions_while_the_application_edits() {
        check_locked_write("abc", "B", (1, 2, 2), "xaBc", "aBc");
    }

    #[test]
    fn set_text_reports_the_whole_grapheme_in_locked_positions() {
        check_locked_write("a\u{301}b", "x", (0, 2, 1), "xxb", "xb");
    }

    fn switch_before_write(real: &Arc<Real>, state: &State, write: impl FnOnce() -> Result<()>) {
        let a = real.active_session();
        let before = (real.text(), real.directed());
        let held = state.held.borrow().clone();
        let b = real.write(|t| {
            let mut other = lapis_edit::core::EditCore::default();
            other.set_value(&utf16(&before.0));
            other.select_all();
            t.platform.open(other)
        });
        let target = real.clone();
        state.before_write.set(Some(Box::new(move || target.write(|t| t.activate(b)))));
        let result = write();
        assert_eq!(real.active_session(), b);
        assert_eq!(real.text(), before.0);
        assert_eq!(real.sel(), (0, utf16(&before.0).len() as u32));
        real.write(|t| t.activate(a));
        assert_eq!((real.text(), real.directed()), before);
        assert_eq!(*state.held.borrow(), held);
        assert_eq!(result.unwrap_err().code(), TS_E_NOSELECTION);
    }

    fn check_locked_write(read: &str, text: &str, expected: (i32, i32, i32), actual: &str, held: &str) {
        let real = Real::new(read, &[], false);
        in_session(&real, |_| {
            let state = Rc::new(State::new(HWND::default()));
            state.sid.set(real.active_session());
            state.lock.set(TS_LF_READWRITE.0);
            state.held.replace(Some(utf16(read)));
            let store: ITextStoreACP = Store(state.clone()).into();
            real.insert_text(&utf16("x"), (0, 0));
            // SAFETY: synchronous calls on the creating thread.
            unsafe {
                assert_eq!(store.GetEndACP().unwrap(), 3);
                let replace = |word: &str| store.SetText(0, 1, 2, &utf16(word));
                let change = replace(text).unwrap();
                assert_eq!((change.acpStart, change.acpOldEnd, change.acpNewEnd), expected);
                switch_before_write(&real, &state, || replace("word").map(|_| ()));
            }
            assert_eq!(real.text(), actual);
            assert_eq!(*state.held.borrow(), Some(utf16(held)));
        });
    }

    #[test]
    fn acp_store_enforces_locks_and_preserves_surrogate_pairs() {
        let real = Real::new("a😀b", &[], false);
        in_session(&real, |_| {
            real.layout();
            let state = Rc::new(State::new(HWND::default()));
            state.sid.set(real.active_session());
            let store: ITextStoreACP = Store(state.clone()).into();
            // SAFETY: synchronous calls on the creating STA with live buffers.
            unsafe {
                assert_eq!(store.GetEndACP().unwrap_err().code(), TS_E_NOLOCK);
                state.lock.set(TS_LF_READ.0);
                assert_eq!(store.GetEndACP().unwrap(), 4);
                let mut text = [0; 2];
                let (mut got, mut runs, mut next) = (0, 0, 0);
                store
                    .GetText(1, -1, &mut text, &mut got, &mut [], &mut runs, &mut next)
                    .unwrap();
                assert_eq!((got, runs, next), (2, 0, 3));
                assert_eq!(text.as_slice(), utf16("😀"));
                let selection = TS_SELECTION_ACP {
                    acpStart: 1,
                    acpEnd: 3,
                    ..Default::default()
                };
                let select = || store.SetSelection(&[selection]);
                assert_eq!(select().unwrap_err().code(), TS_E_NOLOCK);
                state.lock.set(TS_LF_READWRITE.0);
                switch_before_write(&real, &state, select);
                for ase in [TS_AE_START, TS_AE_END] {
                    let style = TS_SELECTIONSTYLE { ase, ..Default::default() };
                    store.SetSelection(&[TS_SELECTION_ACP { style, ..selection }]).unwrap();
                    let (mut back, mut n) = ([TS_SELECTION_ACP::default()], 0);
                    store.GetSelection(TS_DEFAULT_SELECTION, &mut back, &mut n).unwrap();
                    assert_eq!((n, back[0].acpStart, back[0].acpEnd, back[0].style.ase), (1, 1, 3, ase));
                }
                let mut change = TS_TEXTCHANGE::default();
                let (mut a, mut b) = (0, 0);
                store
                    .InsertTextAtSelection(
                        TS_IAS_QUERYONLY,
                        &utf16("🦊"),
                        &mut a,
                        &mut b,
                        &mut change,
                    )
                    .unwrap();
                assert_eq!((a, b), (1, 3));
                assert_eq!(real.text(), "a😀b");
                store
                    .InsertTextAtSelection(0, &utf16("🦊"), &mut a, &mut b, &mut change)
                    .unwrap();
                assert_eq!(real.text(), "a🦊b");
                assert_eq!(real.sel(), (3, 3));
                assert!(!real.events().is_empty());
                assert_eq!(
                    (change.acpStart, change.acpOldEnd, change.acpNewEnd),
                    (1, 3, 3)
                );
                state.disconnect();
                assert_eq!(store.GetEndACP().unwrap_err().code(), TS_E_NOSELECTION);
                real.set_read_only();
                assert_eq!(store.GetEndACP().unwrap_err().code(), TS_E_READONLY);
            }
        });
    }
}

