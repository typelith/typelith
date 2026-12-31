//! Protocol scripts: a sequence of platform callbacks written as a script, replayed directly on the core; the output (text, selection, composition, events) is compared with expectations.
//!
//! ```text
//! # ime/pinyin-ni.mac
//! setMarkedText "n" sel(1,0) repl(nil)
//! setMarkedText "ni" sel(2,0) repl(nil)
//! insertText "x" repl(nil)
//! expect text="x" sel=1 marked=nil events=[compositionstart, …, compositionend "x"]
//! ```
//!
//! Commands:
//! - macOS / iOS: `setMarkedText "s" sel(loc,len) repl(nil|loc,len)`, `insertText "s" repl(…)`, `unmarkText`, `discardMarkedText`,
//!   `deleteBackward`, `deleteForward`, `setText "s"`, `selector moveLeft:`
//! - General: `key <Key> [shift ctrl alt meta]`, `select a b`, `tick [n]`, `latency toTs toPlatform`, `rewrite <start> <end> "s" [force]`
//!   (T1 sends it at the mirror's rev), `controlled upper|lower|none`, `filter kind=arg …`, `multiline`, `geometry mono <advance> <lineHeight>`,
//!   `paste "s"` (written into the fake clipboard first, then Cmd+V)
//! - macOS bridge ([`lapis_edit::surface`], `NSTextInputClient` semantics: NSRange, `NSNotFound`, window coordinates): `client.setMarkedText "s" sel(loc,len)
//!   [repl(NSNotFound|loc,len) [clauses(a-b*,c-d)]]`, `client.insertText "s" [repl(…)]`, `client.unmarkText`, `client.doCommandBySelector moveLeft:`,
//!   `client.beginKey`, `client.activate`, `client.deactivate`, `client.listeners on|off`, `transform <tx> <ty> [clip x y w h]`
//! - iOS bridge ([`lapis_edit::ios`], `UITextInput` semantics: sessions addressed by view, positions may be `foreign`, program messages wrapped in
//!   `inputDelegate` will/did by Main's pump): `uitext.open editable|resident|static [name=value …]` (attributes as on `<Input>`, giving the keyboard traits),
//!   `uitext.insertText "s"`, `uitext.deleteBackward`, `uitext.setMarkedText "s" sel(loc,len) [clauses(a-b*,c-d)]` (`*` current clause, `~` converted),
//!   `uitext.unmarkText`, `uitext.setText "s"`, `uitext.replace <s> <e> "s"`, `uitext.setSelectedRange <s> <e>`,
//!   `uitext.shouldChangeText "s"`, `uitext.perform copy:|cut:|paste:|select:|selectAll:|delete:|undo:|redo:`,
//!   `uitext.rewrite <s> <e> "s" [force]` (T1 sends it at the mirror's rev into Main's inbox), `uitext.setSel <s> <e>`, `uitext.pump [dictate "s"]`
//!   (delivers the inbox; `dictate` re-entrantly inserts in textWillChange, Flutter #84419), `uitext.resign`, `uitext.close`
//! - `expect text="…" sel=a[,b] marked=nil|a,b rev=n mirror="…" events=[…] firstRect(a,b)=x,y,w,h clipboard="…"`
//!   macOS bridge: `selectedRange=loc,len|NSNotFound markedRange=… substring(loc,len)="s"@loc,len|nil windowRect(loc,len)=x,y,w,h,loc,len
//!   charIndex(x,y)=n|NSNotFound route[printable,cmd,base=c,ime,…]=Ime|Ts|AskTs|Command("copy:") keyResult=0|1|2 effects=[…] menu=bits`
//!   (`events` are those dispatched since the last expect, separated by `;`)
//!   iOS bridge: `delegate=[SelectionWill; TextWill; …]` (inputDelegate notifications since the last expect), `uiEffects=[…]`, `shouldChange=true|false`,
//!   `selectedTextRange=a,b`, `markedTextRange=nil|a,b`, `textInRange(a,b)="s"|nil`, `positionFrom(p,off)=n|nil`,
//!   `positionIn(p,left|right|up|down,off)=n|nil`, `selectionRects(a,b)=[x,y,w,h,se;…]`, `caretRect(p)=x,y,w,h|nil`,
//!   `viewFirstRect(a,b)=x,y,w,h|nil`, `closestPosition(x,y)=n`, `canPerform[copy:]=true|false`, `canBecomeFirstResponder=…`,
//!   `resigned=[sid…]`, `clauses=[a-b*;…]` (a position written `foreign` is a foreign `UITextPosition`)

use lapis_edit::core::ClauseStyle;
use lapis_edit::core::{Direction, EditCore, FieldConfig, Granularity};
use lapis_edit::filter::FilterSet;
use lapis_edit::geometry::monospace;
use lapis_edit::keymap::{self, Command};
use lapis_edit::op::Origin;
use lapis_edit::geometry::{Affine2, FieldTransform, Rect};
use lapis_edit::ios::{self, Notify, Traits, UiKit, ViewKind, POS_INVALID};
use lapis_edit::surface::{KeyInfo, NS_NOT_FOUND, MainEditState};
use crate::mirror::Mirror;
use lapis_edit::platform::{Msg, VirtualPlatform};
use lapis_edit::protocol::Rewrite;
use lapis_edit::selection::Affinity;
use lapis_edit::utf16;
use std::sync::Arc;

#[derive(Debug)]
pub struct ScriptError {
    pub line: usize,
    pub message: String,
}

impl std::fmt::Display for ScriptError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "line {}: {}", self.line, self.message)
    }
}

fn tokens(line: &str) -> Result<Vec<String>, String> {
    let mut out = vec![];
    let mut cur = String::new();
    let mut it = line.chars().peekable();
    let mut in_str = false;
    let mut depth = 0;
    while let Some(c) = it.next() {
        if in_str {
            match c {
                '\\' => match it.next() {
                    Some('n') => cur.push('\n'),
                    Some('r') => cur.push('\r'),
                    Some('t') => cur.push('\t'),
                    Some('u') => {
                        if it.next() != Some('{') {
                            return Err("bad \\u escape".into());
                        }
                        let mut hex = String::new();
                        for d in it.by_ref() {
                            if d == '}' {
                                break;
                            }
                            hex.push(d);
                        }
                        let v = u32::from_str_radix(&hex, 16).map_err(|_| "bad \\u escape")?;
                        cur.push(char::from_u32(v).ok_or("bad code point")?);
                    }
                    Some(o) => cur.push(o),
                    None => return Err("dangling escape".into()),
                },
                '"' => {
                    in_str = false;
                    cur.push('"');
                }
                _ => cur.push(c),
            }
            continue;
        }
        match c {
            '"' => {
                in_str = true;
                cur.push('"');
            }
            '[' => {
                depth += 1;
                cur.push(c);
            }
            ']' => {
                depth -= 1;
                cur.push(c);
            }
            ' ' | '\t' if depth == 0 => {
                if !cur.is_empty() {
                    out.push(std::mem::take(&mut cur));
                }
            }
            '#' if depth == 0 && cur.is_empty() => break,
            _ => cur.push(c),
        }
    }
    if in_str {
        return Err("unterminated string".into());
    }
    if !cur.is_empty() {
        out.push(cur);
    }
    Ok(out)
}

fn unquote(s: &str) -> Result<String, String> {
    s.strip_prefix('"').and_then(|s| s.strip_suffix('"')).map(str::to_string).ok_or_else(|| format!("expected a string, got {s}"))
}

fn paren2(s: &str, name: &str) -> Result<Option<(u32, u32)>, String> {
    let inner = s.strip_prefix(name).and_then(|s| s.strip_prefix('(')).and_then(|s| s.strip_suffix(')')).ok_or_else(|| format!("expected {name}(…), got {s}"))?;
    if inner == "nil" {
        return Ok(None);
    }
    let (a, b) = inner.split_once(',').ok_or_else(|| format!("expected {name}(a,b)"))?;
    Ok(Some((a.trim().parse().map_err(|_| "bad number")?, b.trim().parse().map_err(|_| "bad number")?)))
}

fn num(s: Option<&String>) -> Result<i64, String> {
    s.ok_or("missing number")?.parse().map_err(|_| format!("bad number {s:?}"))
}

/// Run state of a script: a virtual platform, one session and its T1 mirror.
pub struct Runner {
    pub platform: VirtualPlatform,
    /// State of the macOS bridge (`client.*` commands go through [`MainEditState`] with `NSTextInputClient` semantics; the session lives in `platform` and is lent to Main for the call)
    pub surface: lapis_edit::surface::SurfaceEditState,
    /// State of the iOS bridge (`uitext.*` commands; the session is also in `platform`)
    pub ios: lapis_edit::ios::IosState,
    /// iOS: inputDelegate notifications and view effects since the last expect
    ios_log: Vec<String>,
    ios_effects: Vec<String>,
    should_change: Option<bool>,
    pub sid: u64,
    pub mirror: Mirror,
    controlled: Option<fn(&str) -> String>,
    config: FieldConfig,
    filters: FilterSet,
    geometry: Option<(f32, f32)>,
}

impl Default for Runner {
    fn default() -> Self {
        Self::new()
    }
}

impl Runner {
    pub fn new() -> Self {
        let mut platform = VirtualPlatform::new();
        let core = EditCore::default();
        let sid = platform.open(core);
        let mirror = Mirror::new(sid, platform.core(sid).unwrap());
        let mut surface = lapis_edit::surface::SurfaceEditState::default();
        surface.active = sid;
        surface.window_key = true;
        Runner {
            platform,
            surface,
            ios: Default::default(),
            ios_log: vec![],
            ios_effects: vec![],
            should_change: None,
            sid,
            mirror,
            controlled: None,
            config: FieldConfig::default(),
            filters: FilterSet::default(),
            geometry: None,
        }
    }
    fn core(&self) -> &EditCore {
        self.platform.core(self.sid).unwrap()
    }
    /// Delivers due batches: the mirror applies them and reconciles when controlled.
    pub fn pump(&mut self) {
        while let Some(b) = self.platform.poll() {
            if !self.mirror.apply(&b) {
                // Lost batch: full resync (a defect; must not happen in scripts)
                let sid = self.sid;
                self.mirror = Mirror { events: std::mem::take(&mut self.mirror.events), resyncs: self.mirror.resyncs, ..Mirror::new(sid, self.core()) };
            }
            self.platform.send(Msg::Ack { sid: self.sid, rev: self.mirror.rev });
            if let Some(f) = self.controlled {
                let desired = utf16(&f(&self.mirror.text_string()));
                if let Some(r) = self.mirror.reconcile(&desired) {
                    // iOS: T1's rewrite goes into Main's inbox; the pump delivers it on the main thread wrapped in will/did (`uitext.pump`)
                    if self.platform.session(self.sid).is_some_and(|s| s.view.is_some()) {
                        self.ios.enqueue(Msg::Rewrite(r));
                    } else {
                        self.platform.send(Msg::Rewrite(r));
                    }
                }
            }
        }
        if let Some((adv, lh)) = self.geometry {
            let core = self.core();
            let mut g = monospace(&core.text(), adv, lh, &[]);
            g.text_rev = core.rev();
            self.platform.send(Msg::Geometry { sid: self.sid, geometry: Arc::new(g) });
            // Delivering geometry produces no batch
        }
    }
    fn reopen(&mut self) {
        // The iOS view and traits belong to the field: they move to the reopened session.
        let (view, traits) = self.platform.sessions.get_mut(self.sid).map(|s| (s.view.take(), std::mem::take(&mut s.traits))).unwrap();
        let (mut core, _) = self.platform.close(self.sid).unwrap();
        core.set_config(self.config.clone());
        core.set_filters(self.filters.clone());
        self.sid = self.platform.open(core);
        self.surface.active = self.sid;
        let s = self.platform.sessions.get_mut(self.sid).unwrap();
        (s.view, s.traits) = (view, traits);
        let events = std::mem::take(&mut self.mirror.events);
        self.mirror = Mirror { events, ..Mirror::new(self.sid, self.core()) };
    }

    pub fn run(&mut self, script: &str) -> Result<(), ScriptError> {
        for (i, raw) in script.lines().enumerate() {
            let err = |message: String| ScriptError { line: i + 1, message };
            let t = tokens(raw).map_err(err)?;
            if t.is_empty() {
                continue;
            }
            self.step(&t).map_err(|m| ScriptError { line: i + 1, message: format!("{m}\n  in: {}", raw.trim()) })?;
        }
        Ok(())
    }

    /// Does one thing on the macOS bridge (`client.*`): the session is lent to Main and returned afterwards.
    fn client<R>(&mut self, f: impl FnOnce(&mut MainEditState) -> R) -> R {
        let mut main = MainEditState { platform: std::mem::take(&mut self.platform), surface: std::mem::take(&mut self.surface), ios: std::mem::take(&mut self.ios) };
        let r = f(&mut main);
        self.platform = main.platform;
        self.surface = main.surface;
        self.ios = main.ios;
        r
    }
    fn client_ref<R>(&mut self, f: impl FnOnce(&MainEditState) -> R) -> R {
        self.client(|t| f(t))
    }

    fn with(&mut self, f: impl FnOnce(&mut EditCore)) {
        let sid = self.sid;
        self.platform.with(sid, f);
    }

    fn step(&mut self, t: &[String]) -> Result<(), String> {
        let sid = self.sid;
        match t[0].as_str() {
            "setMarkedText" => {
                let s = utf16(&unquote(t.get(1).ok_or("missing text")?)?);
                let (loc, len) = paren2(t.get(2).ok_or("missing sel")?, "sel")?.unwrap_or((0, 0));
                let repl = match t.get(3) {
                    Some(r) => paren2(r, "repl")?.map(|(a, b)| a..a + b),
                    None => None,
                };
                self.with(|c| c.set_marked(&s, loc..loc + len, repl));
            }
            "insertText" => {
                let s = utf16(&unquote(t.get(1).ok_or("missing text")?)?);
                let repl = match t.get(2) {
                    Some(r) => paren2(r, "repl")?.map(|(a, b)| a..a + b),
                    None => None,
                };
                self.with(|c| c.insert(&s, repl, Origin::Ime));
            }
            "unmarkText" => self.with(|c| c.unmark()),
            "discardMarkedText" => self.with(|c| c.discard_marked()),
            "deleteBackward" => self.with(|c| c.delete(Direction::Backward, Granularity::Character, Origin::Key)),
            "deleteForward" => self.with(|c| c.delete(Direction::Forward, Granularity::Character, Origin::Key)),
            "setText" => {
                let s = utf16(&unquote(t.get(1).ok_or("missing text")?)?);
                self.with(|c| c.set_text(&s, Origin::Autofill));
            }
            "selector" => {
                let cmd = Command::from_selector(t.get(1).ok_or("missing selector")?).ok_or("unknown selector")?;
                self.platform.command(sid, &cmd);
            }
            "key" => {
                let key = t.get(1).ok_or("missing key")?.clone();
                let key = if key.starts_with('"') { unquote(&key)? } else { key };
                let mut mods = 0;
                for m in &t[2..] {
                    mods |= match m.as_str() {
                        "shift" => keymap::SHIFT,
                        "ctrl" => keymap::CTRL,
                        "alt" => keymap::ALT,
                        "meta" => keymap::META,
                        _ => return Err(format!("unknown modifier {m}")),
                    };
                }
                self.platform.key(sid, &key, mods);
            }
            "paste" => {
                let s = utf16(&unquote(t.get(1).ok_or("missing text")?)?);
                use lapis_edit::clipboard::Clipboard;
                self.platform.clipboard.write_text(&s);
                self.platform.key(sid, "v", keymap::META);
            }
            "select" => {
                let (a, b) = (num(t.get(1))? as u32, num(t.get(2))? as u32);
                self.with(|c| c.set_selection(a, b, Affinity::Downstream, Origin::Pointer));
            }
            "tick" => {
                let n = t.get(1).map(|s| s.parse::<u64>().unwrap_or(1)).unwrap_or(1);
                for _ in 0..n {
                    self.platform.tick();
                    self.pump();
                }
            }
            "latency" => self.platform.set_latency(num(t.get(1))? as u64, num(t.get(2))? as u64),
            "rewrite" => {
                let (a, b) = (num(t.get(1))? as u32, num(t.get(2))? as u32);
                let s = utf16(&unquote(t.get(3).ok_or("missing text")?)?);
                let force = t.get(4).is_some_and(|f| f == "force");
                self.mirror.inflight = Some(self.mirror.rev);
                let r = Rewrite { sid, base_rev: self.mirror.rev, range: a..b, text: s, sel: None, force };
                self.platform.send(Msg::Rewrite(r));
            }
            "controlled" => {
                self.controlled = match t.get(1).map(String::as_str) {
                    Some("upper") => Some(|s: &str| s.to_uppercase()),
                    Some("lower") => Some(|s: &str| s.to_lowercase()),
                    Some("clear") => Some(|_s: &str| String::new()),
                    _ => None,
                };
            }
            "filter" => {
                let spec: Vec<String> = t[1..].iter().map(|kv| kv.replacen('=', "\u{1f}", 1)).collect();
                self.filters = FilterSet::parse(&spec.join("\u{1e}"))?;
                self.reopen();
            }
            "multiline" => {
                self.config.multiline = true;
                self.reopen();
            }
            "geometry" => {
                if t.get(1).map(String::as_str) != Some("mono") {
                    return Err("only `geometry mono <advance> <lineHeight>`".into());
                }
                let adv: f32 = t.get(2).ok_or("advance")?.parse().map_err(|_| "bad advance")?;
                let lh: f32 = t.get(3).ok_or("line height")?.parse().map_err(|_| "bad line height")?;
                self.geometry = Some((adv, lh));
            }
            "client.setMarkedText" => {
                let s = utf16(&unquote(t.get(1).ok_or("missing text")?)?);
                let (sl, sn) = ns_paren(t.get(2).ok_or("missing sel")?, "sel")?;
                let (rl, rn) = match t.get(3) {
                    Some(r) => ns_paren(r, "repl")?,
                    None => (NS_NOT_FOUND, 0),
                };
                let clauses = parse_clauses(t.get(4).map(|s| s.as_str()))?;
                self.client(|c| c.set_marked_text_clauses(&s, (sl, sn), (rl, rn), &clauses));
            }
            "client.insertText" => {
                let s = utf16(&unquote(t.get(1).ok_or("missing text")?)?);
                let (rl, rn) = match t.get(2) {
                    Some(r) => ns_paren(r, "repl")?,
                    None => (NS_NOT_FOUND, 0),
                };
                self.client(|c| c.insert_text(&s, rl, rn));
            }
            "client.unmarkText" => self.client(|c| c.unmark_text()),
            "client.doCommandBySelector" => {
                let sel = t.get(1).ok_or("missing selector")?.clone();
                let mut cb = self.platform.clipboard.clone();
                self.client(|c| c.do_command(&sel, Some(&mut cb)));
                self.platform.clipboard = cb;
            }
            "client.beginKey" => self.client(|c| c.begin_key()),
            "client.activate" => {
                let sid = self.sid;
                self.client(|c| c.activate(sid));
            }
            "client.deactivate" => {
                let sid = self.sid;
                self.client(|c| c.deactivate(sid));
            }
            "client.listeners" => self.surface.ts_keydown = t.get(1).is_some_and(|v| v == "on"),
            "transform" => {
                // transform <tx> <ty> [clip <x> <y> <w> <h>]: field-local → window (top-left origin)
                let f = |i: usize| -> Result<f32, String> { t.get(i).ok_or("missing number")?.parse::<f32>().map_err(|_| "bad number".to_string()) };
                let (tx, ty) = (f(1)?, f(2)?);
                let clip = if t.get(3).map(String::as_str) == Some("clip") { Rect::new(f(4)?, f(5)?, f(6)?, f(7)?) } else { Rect::new(-1e6, -1e6, 2e6, 2e6) };
                let sid = self.sid;
                let tr = FieldTransform { owner: 0, frame_seq: 0, to_window: Affine2::translate(tx, ty), clip, visible: true };
                self.client(|c| c.set_transform(sid, tr));
            }
            c if c.starts_with("uitext.") => self.uitext(c, &t[1..])?,
            "expect" => return self.expect(&t[1..]),
            other => return Err(format!("unknown command {other}")),
        }
        self.pump();
        Ok(())
    }

    fn expect(&mut self, items: &[String]) -> Result<(), String> {
        let events = std::mem::take(&mut self.mirror.events);
        let mut errors = vec![];
        for item in items {
            let core = self.platform.core(self.sid).unwrap().clone();
            // The first `=` not inside brackets (`route[base=a]=Ime`)
            let mut depth = 0i32;
            let eq = item.char_indices().find(|&(_, ch)| {
                match ch {
                    '[' => depth += 1,
                    ']' => depth -= 1,
                    _ => {}
                }
                ch == '=' && depth == 0
            });
            let (k, v) = eq.map(|(i, _)| (&item[..i], &item[i + 1..])).ok_or_else(|| format!("expected key=value, got {item}"))?;
            let got = match k {
                "text" => core.text_string(),
                "mirror" => self.mirror.text_string(),
                "sel" => {
                    let s = core.selection();
                    if s.is_collapsed() {
                        format!("{}", s.focus)
                    } else {
                        format!("{},{}", s.anchor, s.focus)
                    }
                }
                "marked" => core.marked_range().map_or("nil".into(), |m| format!("{},{}", m.start, m.end)),
                "clauses" => format!("[{}]", core.marked().into_iter().flat_map(|m| &m.clauses).map(|(r, cur)| format!("{}-{}{}", r.start, r.end, match cur { ClauseStyle::Raw => "", ClauseStyle::Converted => "~", ClauseStyle::TargetConverted => "*" })).collect::<Vec<_>>().join("; ")),
                "rev" => core.rev().to_string(),
                "undo" => format!("{},{}", core.can_undo(), core.can_redo()),
                "clipboard" => {
                    use lapis_edit::clipboard::Clipboard;
                    self.platform.clipboard.clone().read_text().map(|t| String::from_utf16_lossy(&t)).unwrap_or_default()
                }
                "events" => format!("[{}]", events.join("; ")),
                k if k.starts_with("firstRect(") => {
                    let (a, b) = paren2(k, "firstRect")?.ok_or("firstRect(a,b)")?;
                    let (r, actual) = core.first_rect(a..b).ok_or("no geometry")?;
                    format!("{},{},{},{},{}..{}", r.x, r.y, r.w, r.h, actual.start, actual.end)
                }
                "selectedRange" => {
                    let r = self.client_ref(|c| c.selected_range());
                    ns_show(r)
                }
                "markedRange" => {
                    let r = self.client_ref(|c| c.marked_range());
                    ns_show(r)
                }
                "keyResult" => self.client(|c| c.end_key()).to_string(),
                "effects" => {
                    let e = self.client(|c| c.surface.take_effects());
                    format!("[{}]", e.iter().map(|e| format!("{e:?}")).collect::<Vec<_>>().join("; "))
                }
                "menu" => {
                    use lapis_edit::clipboard::Clipboard;
                    let has = self.platform.clipboard.clone().read_text().is_some_and(|t| !t.is_empty());
                    self.client_ref(|c| c.menu_state(has)).to_string()
                }
                k if k.starts_with("substring(") => {
                    let (a, b) = ns_paren(k, "substring")?;
                    match self.client_ref(|c| c.attributed_substring(a, b)) {
                        Some((s, r)) => format!("{:?}@{}", String::from_utf16_lossy(&s), ns_show(r)),
                        None => "nil".into(),
                    }
                }
                k if k.starts_with("windowRect(") => {
                    let (a, b) = ns_paren(k, "windowRect")?;
                    match self.client_ref(|c| c.first_rect(a, b)) {
                        Some((r, act)) => format!("{},{},{},{},{}", r.x, r.y, r.w, r.h, ns_show(act)),
                        None => "nil".into(),
                    }
                }
                k if k.starts_with("charIndex(") => {
                    let inner = k.strip_prefix("charIndex(").and_then(|s| s.strip_suffix(')')).ok_or("charIndex(x,y)")?;
                    let (x, y) = inner.split_once(',').ok_or("charIndex(x,y)")?;
                    let (x, y): (f32, f32) = (x.trim().parse().map_err(|_| "bad x")?, y.trim().parse().map_err(|_| "bad y")?);
                    let i = self.client_ref(|c| c.character_index_for_point(x, y));
                    if i == NS_NOT_FOUND { "NSNotFound".into() } else { i.to_string() }
                }
                k if k.starts_with("route[") => {
                    let inner = k.strip_prefix("route[").and_then(|s| s.strip_suffix(']')).ok_or("route[…]")?;
                    let mut info = KeyInfo::default();
                    for f in inner.split(',').map(str::trim).filter(|f| !f.is_empty()) {
                        match f {
                            "printable" => info.printable = true,
                            "shift" => info.shift = true,
                            "ctrl" => info.non_text = true,
                            "alt" => info.word = true,
                            "cmd" => info.shortcut = true,
                            "fn" => info.func = true,
                            "ime" => info.ime_source = true,
                            "queued" => info.queued = true,
                            f if f.starts_with("base=") => info.base = f[5..].chars().next(),
                            other => return Err(format!("unknown key flag {other}")),
                        }
                    }
                    format!("{:?}", self.client_ref(|c| c.route(&info)))
                }
                k if k.starts_with("uitext") || IOS_KEYS.iter().any(|p| k.starts_with(p)) => self.expect_ios(k)?,
                _ => return Err(format!("unknown expectation {k}")),
            };
            // String values are unquoted (escapes were expanded by the tokenizer)
            let want = if matches!(k, "text" | "mirror" | "clipboard") { unquote(v)? } else { v.to_string() };
            if got != want {
                errors.push(format!("{k}: expected {want:?}, got {got:?}"));
            }
        }
        if errors.is_empty() {
            Ok(())
        } else {
            Err(errors.join("\n  "))
        }
    }
}

/// Expectation keys of the iOS bridge (prefixes).
const IOS_KEYS: [&str; 15] = [
    "delegate",
    "uiEffects",
    "shouldChange",
    "selectedTextRange",
    "markedTextRange",
    "textInRange(",
    "positionFrom(",
    "positionIn(",
    "selectionRects(",
    "caretRect(",
    "viewFirstRect(",
    "closestPosition(",
    "canPerform[",
    "canBecomeFirstResponder",
    "resigned",
];

/// UITextPosition: a number or `foreign` (a foreign position, [`POS_INVALID`] on the C ABI).
fn upos(s: &str) -> Result<i64, String> {
    let s = s.trim();
    if s == "foreign" || s == "nil" {
        return Ok(POS_INVALID);
    }
    s.parse().map_err(|_| format!("bad position {s}"))
}

/// The arguments of `name(a,b,…)`.
fn args<'a>(k: &'a str, name: &str) -> Result<Vec<&'a str>, String> {
    let inner = k.strip_prefix(name).and_then(|s| s.strip_prefix('(')).and_then(|s| s.strip_suffix(')')).ok_or_else(|| format!("expected {name}(…), got {k}"))?;
    Ok(inner.split(',').map(str::trim).collect())
}

fn show_rect(r: lapis_edit::geometry::Rect) -> String {
    format!("{},{},{},{}", r.x, r.y, r.w, r.h)
}

/// The fake UIKit of scripts: records inputDelegate notifications and view effects; with `dictate`, re-entrantly inserts in textWillChange.
struct ScriptKit<'a> {
    main: &'a parking_lot::Mutex<MainEditState>,
    log: std::cell::RefCell<Vec<String>>,
    effects: std::cell::RefCell<Vec<String>>,
    dictate: Option<Vec<u16>>,
}

impl UiKit for ScriptKit<'_> {
    fn notify(&self, sid: u64, n: Notify) {
        self.log.borrow_mut().push(format!("{n:?}"));
        if n == Notify::TextWill {
            if let Some(d) = &self.dictate {
                self.main.lock().ios_insert_text(sid, d);
            }
        }
    }
    fn effect(&self, e: &ios::IosEffect) {
        self.effects.borrow_mut().push(format!("{e:?}"));
    }
}

impl Runner {
    fn take_ios_effects(&mut self) {
        let e = self.ios.take_effects();
        self.ios_effects.extend(e.iter().map(|e| format!("{e:?}")));
    }

    fn uitext(&mut self, cmd: &str, t: &[String]) -> Result<(), String> {
        let sid = self.sid;
        let text = |i: usize| -> Result<Vec<u16>, String> { Ok(utf16(&unquote(t.get(i).ok_or("missing text")?)?)) };
        match cmd {
            "uitext.open" => {
                let kind = match t.first().map(String::as_str) {
                    Some("editable") | None => ViewKind::Editable,
                    Some("resident") => ViewKind::Resident,
                    Some("static") => ViewKind::Static,
                    Some(o) => return Err(format!("unknown view kind {o}")),
                };
                let kv: Vec<(String, String)> = t.iter().skip(1).map(|a| match a.split_once('=') {
                    Some((k, v)) => (k.to_string(), v.trim_matches('"').to_string()),
                    None => (a.clone(), String::new()),
                }).collect();
                let refs: Vec<(&str, &str)> = kv.iter().map(|(a, b)| (a.as_str(), b.as_str())).collect();
                let traits = Traits::from_attrs(&refs, self.config.multiline);
                if traits.secure != self.config.secure {
                    self.config.secure = traits.secure;
                    self.reopen();
                }
                let sid = self.sid;
                self.client(|c| c.ios_open(sid, kind, traits));
            }
            "uitext.insertText" => {
                let s = text(0)?;
                self.client(|c| c.ios_insert_text(sid, &s));
            }
            "uitext.deleteBackward" => self.client(|c| c.ios_delete_backward(sid)),
            "uitext.setMarkedText" => {
                let s = text(0)?;
                let (sl, sn) = paren2(t.get(1).ok_or("missing sel")?, "sel")?.unwrap_or((0, 0));
                let clauses = parse_clauses(t.get(2).map(|s| s.as_str()))?;
                self.client(|c| c.ios_set_marked_text(sid, &s, sl as u64, sn as u64, &clauses));
            }
            "uitext.unmarkText" => self.client(|c| c.ios_unmark_text(sid)),
            "uitext.setText" => {
                let s = text(0)?;
                self.client(|c| c.ios_set_text(sid, &s));
            }
            "uitext.replace" => {
                let (a, b) = (upos(t.first().ok_or("missing start")?)?, upos(t.get(1).ok_or("missing end")?)?);
                let s = text(2)?;
                self.client(|c| c.ios_replace(sid, a, b, &s));
            }
            "uitext.setSelectedRange" => {
                let (a, b) = (upos(t.first().ok_or("missing start")?)?, upos(t.get(1).ok_or("missing end")?)?);
                self.client(|c| c.ios_set_selected_range(sid, a, b, Affinity::Downstream));
            }
            "uitext.shouldChangeText" => {
                let s = text(0)?;
                let r = self.client(|c| c.ios_should_change_text(sid, &s));
                self.should_change = Some(r);
            }
            "uitext.perform" => {
                let action = t.first().ok_or("missing action")?.clone();
                let mut cb = self.platform.clipboard.clone();
                self.client(|c| c.ios_perform(sid, &action, &mut cb));
                self.platform.clipboard = cb;
            }
            "uitext.rewrite" => {
                let (a, b) = (num(t.first())? as u32, num(t.get(1))? as u32);
                let s = text(2)?;
                let force = t.get(3).is_some_and(|f| f == "force");
                self.mirror.inflight = Some(self.mirror.rev);
                let r = Rewrite { sid, base_rev: self.mirror.rev, range: a..b, text: s, sel: None, force };
                self.ios.enqueue(Msg::Rewrite(r));
            }
            "uitext.setSel" => {
                let (a, b) = (num(t.first())? as u32, num(t.get(1))? as u32);
                let s = lapis_edit::protocol::SetSel { sid, base_rev: self.mirror.rev, sel: lapis_edit::selection::Selection::new(a, b), origin: Origin::Program };
                self.ios.enqueue(Msg::SetSel(s));
            }
            "uitext.pump" => {
                let dictate = match t.first().map(String::as_str) {
                    Some("dictate") => Some(text(1)?),
                    _ => None,
                };
                let main = parking_lot::Mutex::new(MainEditState { platform: std::mem::take(&mut self.platform), surface: std::mem::take(&mut self.surface), ios: std::mem::take(&mut self.ios) });
                let kit = ScriptKit { main: &main, log: Default::default(), effects: Default::default(), dictate };
                let mut cb = lapis_edit::clipboard::MemoryClipboard::default();
                while ios::pump(&main, &kit, &mut cb) {}
                self.ios_log.extend(kit.log.take());
                self.ios_effects.extend(kit.effects.take());
                let main = main.into_inner();
                self.platform = main.platform;
                self.surface = main.surface;
                self.ios = main.ios;
            }
            "uitext.resign" => self.client(|c| c.ios_resigned(sid)),
            "uitext.close" => self.client(|c| c.ios_close(sid, false)),
            other => return Err(format!("unknown command {other}")),
        }
        self.take_ios_effects();
        Ok(())
    }

    fn expect_ios(&mut self, k: &str) -> Result<String, String> {
        let sid = self.sid;
        let opt = |v: Option<u32>| v.map_or("nil".to_string(), |n| n.to_string());
        Ok(match k {
            "delegate" => format!("[{}]", std::mem::take(&mut self.ios_log).join("; ")),
            "uiEffects" => {
                self.take_ios_effects();
                format!("[{}]", std::mem::take(&mut self.ios_effects).join("; "))
            }
            "shouldChange" => self.should_change.map_or("nil".into(), |b| b.to_string()),
            "selectedTextRange" => self.client_ref(|c| c.ios_snapshot(sid)).map_or("nil".into(), |s| format!("{},{}", s.sel_start, s.sel_end)),
            "markedTextRange" => self.client_ref(|c| c.ios_snapshot(sid)).and_then(|s| s.marked).map_or("nil".into(), |(a, b)| format!("{a},{b}")),
            "canBecomeFirstResponder" => self.client_ref(|c| c.ios_can_become_first_responder(sid)).to_string(),
            "resigned" => format!("[{}]", self.ios.resigned.iter().map(|s| if *s == sid { "self".to_string() } else { s.to_string() }).collect::<Vec<_>>().join("; ")),
            k if k.starts_with("textInRange(") => {
                let a = args(k, "textInRange")?;
                let (s, e) = (upos(a[0])?, upos(a.get(1).ok_or("textInRange(a,b)")?)?);
                self.client_ref(|c| c.ios_text_in_range(sid, s, e)).map_or("nil".into(), |t| format!("{:?}", String::from_utf16_lossy(&t)))
            }
            k if k.starts_with("positionFrom(") => {
                let a = args(k, "positionFrom")?;
                let (p, off) = (upos(a[0])?, a.get(1).ok_or("positionFrom(p,off)")?.parse::<i64>().map_err(|_| "bad offset")?);
                opt(self.client_ref(|c| c.ios_position_from(sid, p, off)))
            }
            k if k.starts_with("positionIn(") => {
                let a = args(k, "positionIn")?;
                let p = upos(a[0])?;
                let dir = match a.get(1).copied() {
                    Some("left") => ios::LayoutDir::Left,
                    Some("right") => ios::LayoutDir::Right,
                    Some("up") => ios::LayoutDir::Up,
                    Some("down") => ios::LayoutDir::Down,
                    _ => return Err("positionIn(p,left|right|up|down,off)".into()),
                };
                let off = a.get(2).ok_or("missing offset")?.parse::<i64>().map_err(|_| "bad offset")?;
                opt(self.client_ref(|c| c.ios_position_in_direction(sid, p, dir, off)))
            }
            k if k.starts_with("selectionRects(") => {
                let a = args(k, "selectionRects")?;
                let (s, e) = (upos(a[0])?, upos(a.get(1).ok_or("selectionRects(a,b)")?)?);
                let rs = self.client_ref(|c| c.ios_selection_rects(sid, s, e));
                let flags = |r: &ios::IosSelRect| format!("{}{}", if r.contains_start { "s" } else { "" }, if r.contains_end { "e" } else { "" });
                format!("[{}]", rs.iter().map(|r| format!("{},{}", show_rect(r.rect), flags(r))).collect::<Vec<_>>().join("; "))
            }
            k if k.starts_with("caretRect(") => {
                let a = args(k, "caretRect")?;
                let p = upos(a[0])?;
                self.client_ref(|c| c.ios_caret_rect(sid, p)).map_or("nil".into(), show_rect)
            }
            k if k.starts_with("viewFirstRect(") => {
                let a = args(k, "viewFirstRect")?;
                let (s, e) = (upos(a[0])?, upos(a.get(1).ok_or("viewFirstRect(a,b)")?)?);
                self.client_ref(|c| c.ios_first_rect(sid, s, e)).map_or("nil".into(), show_rect)
            }
            k if k.starts_with("closestPosition(") => {
                let a = args(k, "closestPosition")?;
                let (x, y): (f32, f32) = (a[0].parse().map_err(|_| "bad x")?, a.get(1).ok_or("closestPosition(x,y)")?.parse().map_err(|_| "bad y")?);
                opt(self.client_ref(|c| c.ios_closest_position(sid, x, y, None)).map(|p| p.offset))
            }
            k if k.starts_with("canPerform[") => {
                let action = k.strip_prefix("canPerform[").and_then(|s| s.strip_suffix(']')).ok_or("canPerform[action:]")?.to_string();
                use lapis_edit::clipboard::Clipboard;
                let has = self.platform.clipboard.clone().read_text().is_some_and(|t| !t.is_empty());
                self.client_ref(|c| c.ios_can_perform(sid, &action, has)).to_string()
            }
            _ => return Err(format!("unknown expectation {k}")),
        })
    }
}

/// `name(loc,len)`; `loc` may be `NSNotFound`.
fn ns_paren(s: &str, name: &str) -> Result<(u64, u64), String> {
    let inner = s.strip_prefix(name).and_then(|s| s.strip_prefix('(')).and_then(|s| s.strip_suffix(')')).ok_or_else(|| format!("expected {name}(…), got {s}"))?;
    if inner == "nil" || inner == "NSNotFound" {
        return Ok((NS_NOT_FOUND, 0));
    }
    let (a, b) = inner.split_once(',').ok_or_else(|| format!("expected {name}(loc,len)"))?;
    let loc = if a.trim() == "NSNotFound" { NS_NOT_FOUND } else { a.trim().parse().map_err(|_| "bad number")? };
    Ok((loc, b.trim().parse().map_err(|_| "bad number")?))
}

fn ns_show((loc, len): (u64, u64)) -> String {
    if loc == NS_NOT_FOUND { "NSNotFound".into() } else { format!("{loc},{len}") }
}

/// Replays a script (errors carry the line number).
pub fn run_script(script: &str) -> Result<Runner, ScriptError> {
    let mut r = Runner::new();
    r.run(script)?;
    Ok(r)
}

fn parse_clauses(token: Option<&str>) -> Result<Vec<(u32, u32, ClauseStyle)>, String> {
    let mut clauses = vec![];
    if let Some(c) = token {
        let inner = c.strip_prefix("clauses(").and_then(|c| c.strip_suffix(')')).ok_or("expected clauses(a-b*,…)")?;
        for part in inner.split(',') {
            let cur = match part.as_bytes().last() {
                Some(b'*') => ClauseStyle::TargetConverted,
                Some(b'~') => ClauseStyle::Converted,
                _ => ClauseStyle::Raw,
            };
            let (a, b) = part.trim_end_matches(['*', '~']).split_once('-').ok_or("expected a-b")?;
            clauses.push((a.parse().map_err(|_| "bad clause")?, b.parse().map_err(|_| "bad clause")?, cur));
        }
    }
    Ok(clauses)
}
