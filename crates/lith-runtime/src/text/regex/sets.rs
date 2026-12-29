//! Adapt validated /v atoms to regress 0.12's public pattern syntax.
//! Leave source, captures and the original cache key untouched.

fn strings(property: &str) -> bool {
    matches!(
        property,
        "Basic_Emoji" | "Emoji_Keycap_Sequence" | "RGI_Emoji_Modifier_Sequence"
            | "RGI_Emoji_Flag_Sequence" | "RGI_Emoji_Tag_Sequence" | "RGI_Emoji_ZWJ_Sequence" | "RGI_Emoji"
    )
}

fn is_single_bracket(op: &str) -> bool {
    let b = op.as_bytes();
    if b.len() < 2 || b[0] != b'[' || b[b.len() - 1] != b']' { return false; }
    let (mut i, mut depth) = (0, 0usize);
    while i < b.len() {
        match b[i] {
            b'\\' => i += 1,
            b'[' => depth += 1,
            b']' => { depth -= 1; if depth == 0 { return i + 1 == b.len(); } }
            _ => {}
        }
        i += 1;
    }
    false
}

fn needs_iv_lowering(cls: &str) -> bool {
    let (b, mut i, mut depth) = (cls.as_bytes(), 0, 0usize);
    while i < b.len() {
        match b[i] {
            b'\\' => i += 1,
            b'[' => { depth += 1; if depth >= 2 && b.get(i + 1) == Some(&b'^') { return true; } }
            b']' => depth = depth.saturating_sub(1),
            b'-' | b'&' if depth >= 1 && b.get(i + 1) == Some(&b[i]) => return true,
            _ => {}
        }
        i += 1;
    }
    false
}

// Lower a single-code-point /iv bracket so each operand and nested `[^...]` is
// case-folded before `--`, `&&` or `^` (also valid inside lookbehind).
fn emit_class_iv(out: &mut String, cls: &str) {
    if !needs_iv_lowering(cls) { out.push_str(cls); return; }
    if let Some(rest) = cls.strip_prefix("[^") {
        out.push_str("(?:(?!");
        emit_class_iv(out, &format!("[{rest}"));
        out.push_str(r")[\s\S])");
        return;
    }
    let (b, mut cuts, mut i, mut depth) = (cls.as_bytes(), Vec::new(), 0, 0usize);
    while i < b.len() {
        match b[i] {
            b'\\' => i += 1,
            b'[' => depth += 1,
            b']' => depth = depth.saturating_sub(1),
            b'-' | b'&' if depth == 1 && b.get(i + 1) == Some(&b[i]) => { cuts.push(i); i += 1; }
            _ => {}
        }
        i += 1;
    }
    if !cuts.is_empty() {
        out.push_str("(?:");
        let mut prev = cuts[0];
        for end in cuts.iter().copied().skip(1).chain([cls.len() - 1]) {
            out.push_str(if b[prev] == b'-' { "(?!" } else { "(?=" });
            emit_operand_iv(out, &cls[prev + 2..end]);
            out.push(')');
            prev = end;
        }
        emit_operand_iv(out, &cls[1..cuts[0]]);
        out.push(')');
        return;
    }
    out.push_str("(?:");
    let body = &cls[1..cls.len() - 1];
    let (bb, mut pos, mut lit, mut first) = (body.as_bytes(), 0, 0, true);
    let flush = |out: &mut String, s: &str, first: &mut bool| {
        if !s.is_empty() {
            if !*first { out.push('|'); }
            *first = false;
            out.push('[');
            if s.starts_with('^') { out.push('\\'); }
            out.push_str(s);
            out.push(']');
        }
    };
    while pos < bb.len() {
        match bb[pos] {
            b'\\' => pos += 2,
            b'[' => {
                flush(out, &body[lit..pos], &mut first);
                let (start, mut d) = (pos, 1usize);
                pos += 1;
                while pos < bb.len() && d > 0 {
                    match bb[pos] { b'\\' => pos += 2, b'[' => { d += 1; pos += 1; } b']' => { d -= 1; pos += 1; } _ => pos += 1 }
                }
                if !first { out.push('|'); }
                first = false;
                emit_class_iv(out, &body[start..pos]);
                lit = pos;
            }
            _ => pos += 1,
        }
    }
    flush(out, &body[lit..], &mut first);
    out.push(')');
}

fn emit_operand_iv(out: &mut String, op: &str) {
    if is_single_bracket(op) { emit_class_iv(out, op); return; }
    out.push('[');
    if op.starts_with('^') { out.push('\\'); }
    out.push_str(op);
    out.push(']');
}

// Fix regress 0.12 parse.rs:1323 where `\b` inside a /v class returns `'b'` instead of `\x08`.
fn fix_class_backspace(s: &str) -> Option<String> {
    let (b, mut out, mut i, mut depth, mut copied) = (s.as_bytes(), String::new(), 0, 0usize, 0);
    while i < b.len() {
        match b[i] {
            b'\\' => {
                if depth > 0 && b.get(i + 1) == Some(&b'b') {
                    out.push_str(&s[copied..i]);
                    out.push_str(r"\u{8}");
                    copied = i + 2;
                }
                i += 2;
                continue;
            }
            b'[' => depth += 1,
            b']' => depth = depth.saturating_sub(1),
            _ => {}
        }
        i += 1;
    }
    (copied > 0).then(|| { out.push_str(&s[copied..]); out })
}

// ECMA-262 reserves a punctuator in a /v class only when doubled (`!!`); regress 0.12
// (parse.rs:1332) refuses any two of the set in a row. Escape the first of two
// different ones. A run of one character is copied as it is: it stays an operator or an error.
pub(super) fn escape_lone_punctuators(p: &[u32]) -> Vec<u32> {
    let reserved = |c: u32| char::from_u32(c).is_some_and(|c| "&!#$%*+,.:;<=>?@^`~".contains(c));
    let (mut out, mut i, mut depth) = (Vec::with_capacity(p.len()), 0, 0usize);
    while i < p.len() {
        let (c, mut n) = (p[i], 1);
        if c == 92 {
            n = 2.min(p.len() - i);
        } else if c == 91 {
            depth += 1;
            if p.get(i + 1) == Some(&94) { n = 2; }
        } else if c == 93 {
            depth = depth.saturating_sub(1);
        } else if depth > 0 && reserved(c) {
            while p.get(i + n) == Some(&c) { n += 1; }
            if n == 1 && p.get(i + 1).is_some_and(|&next| reserved(next)) { out.push(92); }
        }
        out.extend_from_slice(&p[i..i + n]);
        i += n;
    }
    out
}

pub(super) fn normalize(pattern: &[u32], icase: bool) -> Option<Vec<u32>> {
    let raw = pattern.iter().copied().map(char::from_u32).collect::<Option<String>>()?;
    let fixed = fix_class_backspace(&raw);
    let s = fixed.as_deref().unwrap_or(&raw);
    let (bytes, mut out) = (s.as_bytes(), String::new());
    let (mut copied, mut i, mut depth, mut start, mut string_set) = (0, 0, 0usize, 0, false);
    let (mut enabled, mut stack) = (icase, Vec::new());
    while i < bytes.len() {
        match bytes[i] {
            b'\\' => {
                i += 1;
                match bytes.get(i)? {
                    b'p' if bytes.get(i + 1) == Some(&b'{') => {
                        let end = i + 2 + s[i + 2..].find('}')?;
                        if strings(&s[i + 2..end]) {
                            if depth == 0 {
                                out.push_str(&s[copied..i - 1]);
                                out.push('['); out.push_str(&s[i - 1..=end]); out.push(']');
                                copied = end + 1;
                            } else { string_set = true; }
                        }
                        i = end;
                    }
                    b'q' => string_set = true,
                    _ => {}
                }
            }
            b'(' if depth == 0 => {
                stack.push(enabled);
                if bytes.get(i + 1) == Some(&b'?') {
                    let mut j = i + 2;
                    if bytes.get(j) == Some(&b'<') && !matches!(bytes.get(j + 1), Some(b'=' | b'!')) {
                        j += s[j..].find('>')? + 1;
                    } else {
                        let mut on = true;
                        while matches!(bytes.get(j), Some(b'i' | b'm' | b's' | b'-')) {
                            if bytes[j] == b'-' { on = false; } else if bytes[j] == b'i' { enabled = on; }
                            j += 1;
                        }
                    }
                    i = j - 1;
                }
            }
            b')' if depth == 0 => { if let Some(prev) = stack.pop() { enabled = prev; } }
            b'[' => { if depth == 0 { start = i; string_set = false; } depth += 1; }
            b']' => {
                depth = depth.checked_sub(1)?;
                if depth == 0 && enabled && !string_set && needs_iv_lowering(&s[start..=i]) {
                    out.push_str(&s[copied..start]);
                    emit_class_iv(&mut out, &s[start..=i]);
                    copied = i + 1;
                }
            }
            _ => {}
        }
        i += 1;
    }
    if copied == 0 && fixed.is_none() { return None; }
    out.push_str(&s[copied..]);
    Some(out.chars().map(u32::from).collect())
}
