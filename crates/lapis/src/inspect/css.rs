//! CSS domain (inspected programs only). Every element has one virtual
//! stylesheet, `lith-inline-<handle>`, holding its inline style values as one
//! line of CSS text; ranges are UTF-16 offsets into that line. The class closure
//! points to a literal quote or the dynamic attribute name. Dynamic sites can
//! resolve to several style records simultaneously. Each is a matched rule in
//! its own virtual sheet, `lith-class-<scriptId>-<line>-<column>`, whose header
//! starts at the literal (Chrome links the rule to the `.tsx`); its declarations
//! are the class style's registered record. `CSS.setStyleTexts` queues writes
//! that T1 applies before its next layout (a rule edit writes every node using
//! that literal), so an edit made while T1 is paused takes effect on the frame
//! after it resumes.
use super::{DomSnapshot, Shared, Value};
use crate::ui::extras::InlineItem;
use crate::ui::style::StyleProps;
use lith_inspector::{value,Fields};
use lith_inspector::dev::Location;
use std::sync::Arc;

const SHEET: &str = "lith-inline-";
const RULE: &str = "lith-class-";

/// A source anchor. An empty selector on a dynamic site is resolved at publication.
pub(crate) struct Site {
    pub(super) id: String,
    location: Location,
    selector: String,
    dynamic: bool,
    /// UTF-16 length of the source anchor.
    len: u32,
}

impl Site {
    /// Only explicit class attributes receive an anchor. The fallback element site is ignored.
    pub(super) fn read(line: &str, l: Location) -> Option<Self> {
        let mut at = 0;
        let mut units = 0;
        for (i, c) in line.char_indices() {
            if units >= l.column as usize {
                at = i;
                break;
            }
            units += c.len_utf16();
            at = i + c.len_utf8();
        }
        let rest = line.get(at..)?;
        let id = format!("{RULE}{}-{}-{}", l.script_id, l.line, l.column);
        // Anchor only the name, including when the expression spans several lines.
        if rest.strip_prefix("class").is_some_and(|tail| tail.trim_start().starts_with('=') || tail.trim().is_empty()) {
            return Some(Self { id, len: 5, location: l, selector: String::new(), dynamic: true });
        }
        let quote = rest.chars().next().filter(|c| matches!(c, '"' | '\'' | '`'))?;
        let body = &rest[1..];
        let end = body.find(quote)?;
        let literal = &body[..end];
        if literal.contains('\\') || literal.contains("${") {
            return None;
        }
        let selector: String = literal.split_whitespace().map(|t| format!(".{t}")).collect();
        Some(Self { id, dynamic: false, len: literal.encode_utf16().count() as u32 + 2, location: l, selector })
    }
    pub(super) fn resolved(self: &Arc<Self>, base: u16) -> Arc<Self> {
        if !self.dynamic { return self.clone(); }
        // The registered style ID is stable for all users of the same evaluated class.
        Arc::new(Self {
            id: format!("{}-{base}", self.id),
            selector: format!(".lapis-class-{base}"),
            location: self.location.clone(),
            len: self.len,
            dynamic: true,
        })
    }
    fn text(&self, decls: &[(String, String)]) -> String {
        format!("{} {{ {} }}", self.selector, style(self.id.as_str(), decls, 0).field("cssText").as_str().unwrap_or_default())
    }
    /// `CSS.styleSheetAdded` header: the sheet starts at the literal, so its rule links to the `.tsx`.
    pub(super) fn header(&self) -> Value {
        let l = &self.location;
        value!({"styleSheetId":self.id,"frameId":"root","sourceURL":l.url,"origin":"regular","title":self.selector,
            "disabled":false,"isInline":false,"isMutable":false,"isConstructed":false,"loadingFailed":false,
            "startLine":l.line,"startColumn":l.column,"endLine":l.line,"endColumn":l.column + self.len,"length":self.len})
    }
}

/// A site with the declarations of its class style's registered record.
pub(crate) struct Rule {
    pub(super) site: Arc<Site>,
    decls: Vec<(String, String)>,
}

impl Rule {
    pub(super) fn new(site: Arc<Site>, base: &StyleProps) -> Self {
        Self { site, decls: declarations(base) }
    }
}

/// (mask field, bit, Lapis property, value field, mode field): the record fields a rule shows.
const DECLS: &[(&str, u32, &str, &str, &str)] = &[
    ("mask", 4, "width", "w", "wMode"), ("mask", 5, "height", "h", "hMode"),
    ("mask2", 0, "min-width", "minW", "minWMode"), ("mask2", 1, "max-width", "maxW", "maxWMode"),
    ("mask2", 2, "min-height", "minH", "minHMode"), ("mask2", 3, "max-height", "maxH", "maxHMode"),
    ("mask", 8, "padding-top", "padT", "padTMode"), ("mask", 9, "padding-right", "padR", "padRMode"),
    ("mask", 10, "padding-bottom", "padB", "padBMode"), ("mask", 11, "padding-left", "padL", "padLMode"),
    ("mask", 12, "margin-top", "marT", "marTMode"), ("mask", 13, "margin-right", "marR", "marRMode"),
    ("mask", 14, "margin-bottom", "marB", "marBMode"), ("mask", 15, "margin-left", "marL", "marLMode"),
    ("mask", 6, "column-gap", "gapX", "gapXMode"), ("mask", 7, "row-gap", "gapY", "gapYMode"),
    ("mask", 16, "flex-grow", "grow", ""), ("mask", 30, "flex-shrink", "shrink", ""),
    ("mask", 17, "background-color", "bg", ""), ("mask", 18, "color", "color", ""),
    ("mask", 19, "border-color", "borderColor", ""), ("mask", 20, "border-width", "borderW", ""),
    ("mask", 21, "border-radius", "radius", ""), ("mask", 23, "opacity", "opacity", ""),
    ("mask", 24, "font-size", "fontSize", ""),
];

/// The rule text of a registered record: its set fields that map onto Lapis properties.
fn declarations(p: &StyleProps) -> Vec<(String, String)> {
    let field = |name: &str| STYLE_FIELD_NAMES.iter().find(|f| f.1 == name).map(|f| p.field_at(f.0));
    let mut out = Vec::new();
    for &(mask, bit, prop, value, mode_field) in DECLS {
        let Some(m) = field(mask) else { continue };
        if (m as u32) & (1 << bit) == 0 {
            continue;
        }
        let Some(&(id, css, kind)) = STYLE_PROPS.iter().find(|q| q.1 == prop) else { continue };
        let Some(v) = field(value) else { continue };
        // The unit bits (remM / dpxM and their second words) are not addressable through field_at.
        let (rem, dpx) = if mask == "mask" { (p.rem_m, p.dpx_m) } else { (p.rem_m2, p.dpx_m2) };
        let (rem, dpx) = (rem & (1 << bit) != 0, dpx & (1 << bit) != 0);
        // A record numbers its modes apart from inline values, and counts ratios for percentages, 1/16 of a px for a rem.
        let (unit, v) = match if mode_field.is_empty() { 1 } else { field(mode_field).map_or(1, |m| m as u32) } {
            _ if rem => ("rem", v / 16.0),
            _ if dpx => ("dpx", v),
            0 if matches!(kind, "size" | "len") => ("auto", 0.0),
            0 | 1 => ("px", v),
            2 => ("pct", hundredth(v)),
            3 => ("fit", 0.0),
            4 => ("vw", hundredth(v)),
            5 => ("vh", hundredth(v)),
            6 => ("min", 0.0),
            7 => ("max", 0.0),
            9 => ("auto", 0.0),
            // A sum, or an inset of the window: Lapis has no text to edit it by.
            _ => continue,
        };
        out.push((css.to_string(), value_text(&InlineItem { prop: id, mode: mode(unit), value: v })));
    }
    out
}

use crate::ui::style::{STYLE_FIELD_NAMES, STYLE_MODES, STYLE_PROPS};

/// The id of mode `name` (px when unknown).
fn mode(name: &str) -> u32 {
    STYLE_MODES.iter().find(|m| m.1 == name).map_or(1, |m| m.0)
}

/// `v` in hundredths, without the noise of the last bits: 0.07 is 7, not 7.000000000000001.
fn hundredth(v: f64) -> f64 {
    (v * 1e8).round() / 1e6
}

fn number(v: f64) -> String {
    if v.fract() == 0.0 && v.abs() < 1e15 { format!("{}", v as i64) } else { format!("{v}") }
}

fn value_text(item: &InlineItem) -> String {
    let kind = STYLE_PROPS.iter().find(|p| p.0 == item.prop).map_or("", |p| p.2);
    let mode = STYLE_MODES.iter().find(|m| m.0 == item.mode).map_or("", |m| m.1);
    match (kind, mode) {
        ("color", _) => format!("#{:08x}", item.value as u32),
        ("time", _) => format!("{}ms", number(item.value)),
        (_, "auto") => "auto".into(),
        (_, "fit" | "min" | "max") => format!("{}-content", mode),
        (_, "pct") => format!("{}%", number(item.value)),
        ("num" | "opacity" | "weight" | "lineHeight" | "enum" | "iter" | "flex", "px") => number(item.value),
        (_, "px") => format!("{}px", number(item.value)),
        (_, "rem" | "vw" | "vh" | "dpx") => format!("{}{mode}", number(item.value)),
        (_, m) => format!("{}/*{m}*/", number(item.value)),
    }
}

/// `name: value` text to (property, mode, value); `None` when Lapis has no such value.
fn parse(name: &str, value: &str) -> Result<(u32, u32, f64), String> {
    let &(id, _, kind) = STYLE_PROPS.iter().find(|p| p.1 == name.trim()).ok_or_else(|| format!("Lapis has no style property {name}"))?;
    let v = value.trim().trim_end_matches("!important").trim();
    if kind == "color" {
        let hex = v.strip_prefix('#').ok_or_else(|| format!("{name}: expected #rgb, #rrggbb or #rrggbbaa"))?;
        let digits: String = match hex.len() {
            3 | 4 => hex.chars().flat_map(|c| [c, c]).collect(),
            6 | 8 => hex.into(),
            _ => return Err(format!("{name}: expected #rgb, #rrggbb or #rrggbbaa")),
        };
        let rgba = u32::from_str_radix(&digits, 16).map_err(|_| format!("{name}: bad color {v}"))?;
        let rgba = if digits.len() == 6 { rgba << 8 | 0xff } else { rgba };
        return Ok((id, mode("px"), f64::from(rgba)));
    }
    if v == "auto" {
        return Ok((id, mode("auto"), 0.0));
    }
    if let Some(m @ ("fit" | "min" | "max")) = v.strip_suffix("-content").filter(|_| kind == "size") {
        return Ok((id, mode(m), 0.0));
    }
    let end = v.find(|c: char| !(c.is_ascii_digit() || c == '.' || c == '-' || c == '+' || c == 'e')).unwrap_or(v.len());
    let n: f64 = v[..end].parse().map_err(|_| format!("{name}: unsupported value {v}"))?;
    let m = match (&v[end..], kind) {
        ("", "size" | "len" | "box" | "abs") if n != 0.0 => return Err(format!("{name}: {v} needs a unit")),
        ("" | "px", _) => mode("px"),
        ("ms", "time") => mode("px"),
        ("s", "time") => return Ok((id, mode("px"), n * 1000.0)),
        ("%", _) => mode("pct"),
        (u @ ("rem" | "vw" | "vh" | "dpx"), _) => mode(u),
        (u, _) => return Err(format!("{name}: unsupported unit {u}")),
    };
    if !n.is_finite() {
        return Err(format!("{name}: not a finite number"));
    }
    Ok((id, m, n))
}

fn range(start: usize, end: usize) -> Value {
    value!({"startLine":0,"startColumn":start,"endLine":0,"endColumn":end})
}

/// The CDP `CSSStyle` of `items` in sheet `sheet`, its text starting at UTF-16 column `at`.
fn style(sheet: &str, items: &[(String, String)], at: usize) -> Value {
    let mut text = String::new();
    let mut properties = Vec::new();
    for (name, value) in items {
        if !text.is_empty() {
            text.push(' ');
        }
        let start = text.encode_utf16().count();
        text.push_str(&format!("{name}: {value};"));
        let end = text.encode_utf16().count();
        properties.push(value!({"name":name,"value":value,"text":format!("{name}: {value};"),"important":false,
            "implicit":false,"disabled":false,"parsedOk":true,"range":range(at + start, at + end)}));
    }
    let len = text.encode_utf16().count();
    value!({"styleSheetId":sheet,"cssProperties":properties,"shorthandEntries":[],"cssText":text,"range":range(at, at + len)})
}

/// A rule's declarations as shown: the latest `setStyleTexts` text, else its record's.
fn rule_decls(shared: &Shared, rule: &Rule) -> Vec<(String, String)> {
    shared.rule_edits.lock().get(&rule.site.id).cloned().unwrap_or_else(|| rule.decls.clone())
}

/// The CDP `CSSRule` of `rule`: selector at 0, style after `selector { `.
fn rule_value(shared: &Shared, rule: &Rule) -> Value {
    let selector = &rule.site.selector;
    let n = selector.encode_utf16().count();
    value!({"styleSheetId":rule.site.id,"origin":"regular",
        "selectorList":{"selectors":[{"text":selector,"range":range(0, n)}],"text":selector},
        "style":style(&rule.site.id, &rule_decls(shared, rule), n + 3)})
}

fn inline_of(s: &DomSnapshot, shared: &Shared, h: u64) -> Result<Vec<(String, String)>, String> {
    let n = s.nodes.get(&h).filter(|n| n.text.is_none()).ok_or("No element with given id found")?;
    let mut items = n.inline.clone();
    // Values a rule edit wrote belong to the rule's sheet.
    if let Some(ruled) = shared.ruled.lock().get(&h) {
        items.retain(|i| !ruled.contains(&i.prop));
    }
    // Writes not yet applied by T1 show as if they were (Chrome reads back right after its edit).
    for &(_, prop, mode, value) in shared.overrides.lock().iter().filter(|o| o.0 == h && !shared.ruled.lock().get(&h).is_some_and(|r| r.contains(&o.1))) {
        items.retain(|i| i.prop != prop);
        if mode != 0 {
            items.push(InlineItem { prop, mode, value });
        }
    }
    items.sort_by_key(|i| i.prop);
    Ok(items.iter().filter_map(|i| Some((STYLE_PROPS.iter().find(|p| p.0 == i.prop)?.1.to_string(), value_text(i)))).collect())
}

/// The elements whose current class resolves to the rule `id`.
fn users(s: &DomSnapshot, id: &str) -> Vec<u64> {
    let mut users: Vec<u64> = s.nodes.iter().filter(|(_, n)| n.rule.as_ref().is_some_and(|r| r.site.id == id)).map(|(&h, _)| h).collect();
    users.sort_unstable();
    users
}

/// The declarations of an edited style text, as property, mode, number and the text shown. Chrome comments out a disabled property.
fn parse_text(text: &str) -> Result<Vec<(u32, u32, f64, (String, String))>, String> {
    let mut out = Vec::new();
    let mut rest = text.trim_start();
    while !rest.is_empty() {
        if let Some(comment) = rest.strip_prefix("/*") {
            // Its own semicolon does not end it.
            rest = comment.split_once("*/").map_or("", |(_, after)| after).trim_start();
            continue;
        }
        let (decl, after) = rest.split_once(';').unwrap_or((rest, ""));
        rest = after.trim_start();
        if decl.trim().is_empty() {
            continue;
        }
        let (name, value) = decl.split_once(':').ok_or_else(|| format!("Cannot parse {decl}"))?;
        let (prop, mode, v) = parse(name, value)?;
        out.push((prop, mode, v, (name.trim().to_string(), value.trim().to_string())));
    }
    Ok(out)
}

/// `setStyleTexts` on a rule: every user of the literal gets the declarations; the rule shows the new text.
fn edit_rule(shared: &Shared, s: &DomSnapshot, sheet: &str, text: &str, writes: &mut Vec<(u64, u32, u32, f64)>) -> Result<Value, String> {
    let users = users(s, sheet);
    let rule = users.first().and_then(|h| s.nodes[h].rule.clone()).ok_or_else(|| format!("No style sheet {sheet}"))?;
    let mut decls = Vec::new();
    let mut props = Vec::new();
    for (prop, mode, v, decl) in parse_text(text)? {
        props.push(prop);
        decls.push(decl);
        writes.extend(users.iter().map(|&h| (h, prop, mode, v)));
    }
    // What the new text no longer declares is taken off the users; it stays the rule's.
    for (name, _) in &rule_decls(shared, &rule) {
        if let Some(p) = STYLE_PROPS.iter().find(|p| p.1 == name).filter(|p| !props.contains(&p.0)) {
            props.push(p.0);
            writes.extend(users.iter().map(|&h| (h, p.0, 0, 0.0)));
        }
    }
    let mut ruled = shared.ruled.lock();
    for &h in &users {
        let r = ruled.entry(h).or_default();
        r.extend(props.iter().filter(|p| !r.contains(p)).copied().collect::<Vec<_>>());
    }
    drop(ruled);
    shared.rule_edits.lock().insert(sheet.to_string(), decls.clone());
    Ok(style(sheet, &decls, rule.site.selector.encode_utf16().count() + 3))
}

/// Gives the elements that came to use an edited rule after the edit what the others have.
pub(super) fn reapply(shared: &Shared, s: &DomSnapshot) {
    let edits = shared.rule_edits.lock();
    if edits.is_empty() {
        return;
    }
    let (mut ruled, mut writes) = (shared.ruled.lock(), Vec::new());
    for (&h, rule) in s.nodes.iter().filter_map(|(h, n)| Some((h, n.rule.as_ref()?))) {
        let Some(decls) = edits.get(&rule.site.id).filter(|_| !ruled.contains_key(&h)) else { continue };
        let mut props = Vec::new();
        for (name, value) in decls {
            let Ok((prop, mode, v)) = parse(name, value) else { continue };
            props.push(prop);
            writes.push((h, prop, mode, v));
        }
        // Declared by the class as it is written, and no longer by the rule.
        for (name, _) in &rule.decls {
            if let Some(p) = STYLE_PROPS.iter().find(|p| p.1 == name).filter(|p| !props.contains(&p.0)) {
                props.push(p.0);
                writes.push((h, p.0, 0, 0.0));
            }
        }
        ruled.insert(h, props);
    }
    drop(ruled);
    shared.overrides.lock().extend(writes);
}

fn sheet_handle(id: &str) -> Result<u64, String> {
    id.strip_prefix(SHEET).and_then(|h| h.parse().ok()).ok_or_else(|| format!("No style sheet {id}"))
}

pub(super) fn command(shared: &Shared, s: &DomSnapshot, handle: Result<u64, String>, method: &str, p: &lith_inspector::dev::Value<'_>) -> Result<Value, String> {
    match method {
        "CSS.getInlineStylesForNode" | "CSS.getInlineStyles" | "CSS.getMatchedStylesForNode" => {
            let h = handle?;
            let inline = style(&format!("{SHEET}{h}"), &inline_of(s, shared, h)?, 0);
            if method != "CSS.getMatchedStylesForNode" {
                return Ok(value!({"inlineStyle":inline}));
            }
            let rules: Vec<Value> = s.nodes[&h].rule.iter().map(|r| value!({"rule":rule_value(shared, r),"matchingSelectors":[0]})).collect();
            Ok(value!({"inlineStyle":inline,"matchedCSSRules":rules,"pseudoElements":[],"inherited":[],"cssKeyframesRules":[]}))
        }
        "CSS.getStyleSheetText" => {
            let id = p.field("styleSheetId").as_str().ok_or("Expected styleSheetId")?;
            if let Some(rule) = users(s, id).first().and_then(|h| s.nodes[h].rule.clone()) {
                return Ok(value!({"text":rule.site.text(&rule_decls(shared, &rule))}));
            }
            let text = style(id, &inline_of(s, shared, sheet_handle(id)?)?, 0).field("cssText").clone();
            Ok(value!({"text":text}))
        }
        "CSS.getComputedStyleForNode" => {
            let h = handle?;
            let n = s.nodes.get(&h).ok_or("No node with given id found")?;
            let computed: Vec<Value> = n.style.iter().flat_map(|style| STYLE_FIELD_NAMES.iter().map(move |&(at, name)| {
                let v = style.field_at(at);
                let value = if name == "bg" || name.ends_with("olor") { format!("#{:08x}", v as u32) } else { number(v) };
                value!({"name":name,"value":value})
            })).collect();
            Ok(value!({"computedStyle":computed,"extraFields":{"isAppearanceBase":false}}))
        }
        "CSS.setStyleTexts" => {
            let mut styles = Vec::new();
            let mut writes = Vec::new();
            let edits = p.field("edits").as_array().ok_or("Expected edits")?;
            // All or nothing: every edit is read before the first one changes anything.
            for edit in edits {
                let sheet = edit.field("styleSheetId").as_str().ok_or("Expected styleSheetId")?;
                parse_text(edit.field("text").as_str().ok_or("Expected text")?)?;
                if !sheet.starts_with(RULE) {
                    inline_of(s, shared, sheet_handle(sheet)?)?;
                } else if users(s, sheet).is_empty() {
                    return Err(format!("No style sheet {sheet}"));
                }
            }
            for edit in edits {
                let sheet = edit.field("styleSheetId").as_str().ok_or("Expected styleSheetId")?;
                if sheet.starts_with(RULE) {
                    styles.push(edit_rule(shared, s, sheet, edit.field("text").as_str().ok_or("Expected text")?, &mut writes)?);
                    continue;
                }
                let h = sheet_handle(sheet)?;
                let old = inline_of(s, shared, h)?;
                let mut set = Vec::new();
                for (prop, mode, v, decl) in parse_text(edit.field("text").as_str().ok_or("Expected text")?)? {
                    set.push((prop, decl));
                    writes.push((h, prop, mode, v));
                }
                for (name, _) in &old {
                    if let Some(p) = STYLE_PROPS.iter().find(|p| p.1 == name).filter(|p| !set.iter().any(|s| s.0 == p.0)) {
                        writes.push((h, p.0, 0, 0.0));
                    }
                }
                // An inline edit takes these properties back from a rule edit.
                if let Some(ruled) = shared.ruled.lock().get_mut(&h) {
                    ruled.retain(|p| !set.iter().any(|s| s.0 == *p));
                }
                styles.push(style(sheet, &set.into_iter().map(|s| s.1).collect::<Vec<_>>(), 0));
            }
            shared.overrides.lock().extend(writes);
            Ok(value!({"styles":styles}))
        }
        _ => Err(format!("{method} is not implemented")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn values_round_trip_through_css_text() {
        let (w, px, v) = parse("width", "48px").unwrap();
        assert_eq!(value_text(&InlineItem { prop: w, mode: px, value: v }), "48px");
        let (bg, m, c) = parse("background-color", "#ff0000").unwrap();
        assert_eq!(value_text(&InlineItem { prop: bg, mode: m, value: c }), "#ff0000ff");
        let (o, m, v) = parse("opacity", "0.5").unwrap();
        assert_eq!(value_text(&InlineItem { prop: o, mode: m, value: v }), "0.5");
        assert!(parse("width", "12").is_err());
        assert!(parse("no-such-thing", "1px").is_err());
        // Ranges count UTF-16 units: "höhe: 1px;" is 10 of them (11 UTF-8 bytes).
        let st = style("lith-inline-1", &[("höhe".into(), "1px".into()), ("width".into(), "48px".into())], 0);
        assert_eq!(st.field("cssProperties").at(1).field("range").field("startColumn"), &value!(11));
        assert_eq!(st.field("range").field("endColumn"), &value!(st.field("cssText").as_str().unwrap().encode_utf16().count()));
    }
    #[test]
    fn a_property_switched_off_in_the_styles_pane_is_a_comment() {
        let node = super::super::DomNode { flags: 0, inline_clipped: false, kind: 1, semantic: None, children: Vec::new(), text: None, source: None, inline: Vec::new(), style: None, rule: None };
        let s = DomSnapshot::new(1, 1, [(1, node)].into_iter().collect());
        for (text, shown) in [
            ("width: 80px; /* height: 40px; */", "width: 80px;"),
            ("/* width: 80px; */ height: 40px;", "height: 40px;"),
            ("/* width: 80px; */", ""),
        ] {
            let reply = command(&Shared::default(), &s, Err(String::new()), "CSS.setStyleTexts",
                &value!({"edits":[{"styleSheetId":"lith-inline-1","text":text}]})).unwrap();
            assert_eq!(reply.field("styles").at(0).field("cssText").as_str(), Some(shown), "{text}");
        }
    }

    #[test]
    fn dynamic_rules_partition_users_at_one_source_location() {
        let location = Location { script_id: "8".into(), url: "file:///main.tsx".into(), line: 0, column: 8 };
        let site = Arc::new(Site::read("😀<View class = {", location).unwrap());
        let node = |base: u16| {
            let mut style = StyleProps::default();
            style.mask = crate::ui::style::B_W;
            style.w = f64::from(base);
            super::super::DomNode { flags: 0, inline_clipped: false,
                kind: 1, semantic: None, children: Vec::new(), text: None, source: None, inline: Vec::new(), style: None,
                rule: Some(Arc::new(Rule::new(site.resolved(base), &style))),
            }
        };
        let nodes = [(1, node(7)), (2, node(9)), (3, node(7))].into_iter().collect();
        let s = DomSnapshot::new(1, 1, nodes);
        let shared = Shared::default();
        let id = "lith-class-8-0-8-7";
        assert_eq!(site.resolved(7).header().field("endColumn"), &value!(13));
        assert_eq!(users(&s, id), [1, 3]);
        let matched = command(&shared, &s, Ok(2), "CSS.getMatchedStylesForNode", &value!({})).unwrap();
        let rule = matched.field("matchedCSSRules").at(0).field("rule");
        assert_eq!(rule.field("styleSheetId"), &value!("lith-class-8-0-8-9"));
        assert_eq!(rule.field("selectorList").field("text"), &value!(".lapis-class-9"));
        command(&shared, &s, Err(String::new()), "CSS.setStyleTexts",
            &value!({"edits":[{"styleSheetId":id,"text":"width: 80px;"}]})).unwrap();
        assert_eq!(shared.overrides.lock().iter().map(|w| w.0).collect::<Vec<_>>(), [1, 3]);
    }

    #[test]
    fn a_rule_shows_css_units_that_read_back_as_the_same_style() {
        use crate::ui::style::*;
        let base = StyleProps { mask: B_W | B_H, w: 1.0, w_mode: 2, h: 0.5, h_mode: 5, ..Default::default() };
        let text = |p: &StyleProps| declarations(p).into_iter().map(|(name, value)| format!("{name}: {value}")).collect::<Vec<_>>().join("; ");
        assert_eq!(text(&base), "width: 100%; height: 50vh");
        assert_eq!(text(&StyleProps { w_mode: 0, h_mode: 3, ..base.clone() }), "width: auto; height: fit-content");
        assert_eq!(text(&StyleProps { w_mode: 1, h_mode: 1, rem_m: B_W, dpx_m: B_H, w: 48.0, h: 3.0, ..base.clone() }), "width: 3rem; height: 3dpx");
        assert_eq!(parse("height", "3dpx").unwrap(), (1, mode("dpx"), 3.0));
        // As `w-full` and `w-1/3` are written; an edit sends every line back.
        for (w, inline) in [(1.0, 100.0), (1.0 / 3.0, 33.333333)] {
            let value = declarations(&StyleProps { mask: B_W, w, ..base.clone() })[0].1.clone();
            assert_eq!(parse("width", &value).unwrap(), (parse("width", "1px").unwrap().0, mode("pct"), inline));
        }
        assert_eq!(parse("height", "fit-content").unwrap().1, mode("fit"));
    }

    #[test]
    fn class_literal_rules_name_their_tsx_site_and_edit_every_user() {
        let line = "  <View class=\"w-12 bg-blue-500\"/>";
        let at = |column| Location { script_id: "7".into(), url: "file:///main.tsx".into(), line: 1, column };
        let site = Site::read(line, at(14)).expect("literal at the quote");
        assert!(Site::read(line, at(3)).is_none(), "not a string literal");
        assert_eq!((site.id.as_str(), site.selector.as_str(), site.len), ("lith-class-7-1-14", ".w-12.bg-blue-500", 18));
        assert_eq!((site.header().field("startLine").as_u64(), site.header().field("startColumn").as_u64()), (Some(1), Some(14)));
        let base = StyleProps { mask: crate::ui::style::B_W | crate::ui::style::B_BG, w: 48.0, rem_m: crate::ui::style::B_W, bg: 0x3b82_f6ff, ..Default::default() };
        let rule = Arc::new(Rule::new(Arc::new(site), &base));
        assert_eq!(rule.decls, [("width".to_string(), "3rem".to_string()), ("background-color".to_string(), "#3b82f6ff".to_string())]);
        let node = |rule: Option<Arc<Rule>>| super::super::DomNode { flags: 0, inline_clipped: false, kind: 1, semantic: None, children: Vec::new(), text: None, source: None, inline: Vec::new(), style: None, rule };
        let nodes = [(1, node(Some(rule.clone()))), (2, node(Some(rule.clone()))), (3, node(None))].into_iter().collect();
        let snapshot = DomSnapshot::new(1, 1, nodes);
        let shared = Shared::default();
        let matched = command(&shared, &snapshot, Ok(2), "CSS.getMatchedStylesForNode", &value!({})).unwrap();
        let r = matched.field("matchedCSSRules").at(0).field("rule");
        assert_eq!(r.field("selectorList").field("text"), &value!(".w-12.bg-blue-500"));
        assert_eq!(r.field("style").field("range").field("startColumn"), &value!(20));
        let edited = command(&shared, &snapshot, Err(String::new()), "CSS.setStyleTexts",
            &value!({"edits":[{"styleSheetId":"lith-class-7-1-14","text":"width: 80px;"}]})).unwrap();
        assert_eq!(edited.field("styles").at(0).field("cssText").as_str(), Some("width: 80px;"));
        let writes: Vec<u64> = shared.overrides.lock().iter().filter(|w| w.2 != 0).map(|w| w.0).collect();
        assert_eq!(writes, [1, 2]);
        // The rule shows the edit; its users' inline sheets do not.
        let matched = command(&shared, &snapshot, Ok(1), "CSS.getMatchedStylesForNode", &value!({})).unwrap();
        assert_eq!(matched.field("matchedCSSRules").at(0).field("rule").field("style").field("cssText").as_str(), Some("width: 80px;"));
        assert_eq!(matched.field("inlineStyle").field("cssText"), &value!(""));
        let text = command(&shared, &snapshot, Err(String::new()), "CSS.getStyleSheetText", &value!({"styleSheetId":"lith-class-7-1-14"})).unwrap();
        assert_eq!(text.field("text").as_str(), Some(".w-12.bg-blue-500 { width: 80px; }"));
        // The declaration that was taken out of the rule is taken off its users.
        let off: Vec<u64> = shared.overrides.lock().iter().filter(|w| w.2 == 0).map(|w| w.0).collect();
        assert_eq!(off, [1, 2]);
        // One that is mounted later is given what the others have.
        let later = DomSnapshot::new(1, 1, [(4, node(Some(rule.clone())))].into_iter().collect());
        reapply(&shared, &later);
        let given: Vec<_> = shared.overrides.lock().iter().filter(|w| w.0 == 4).map(|w| w.2 != 0).collect();
        assert_eq!(given, [true, false], "the width it has now, and no background");
        // An edit that fails as a whole leaves the rule as it was.
        let failed = command(&shared, &snapshot, Err(String::new()), "CSS.setStyleTexts",
            &value!({"edits":[{"styleSheetId":"lith-class-7-1-14","text":"width: 90px;"},{"styleSheetId":"lith-class-7-1-14","text":"nonsense"}]}));
        assert!(failed.is_err());
        let text = command(&shared, &snapshot, Err(String::new()), "CSS.getStyleSheetText", &value!({"styleSheetId":"lith-class-7-1-14"})).unwrap();
        assert_eq!(text.field("text").as_str(), Some(".w-12.bg-blue-500 { width: 80px; }"));
    }
}
