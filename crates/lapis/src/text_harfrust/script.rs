//! Character classification for picking fallback fonts: the script of a code point (ISO 15924, by which fontique finds fallbacks), emoji, and code points that join the previous character.
//! Only scripts common in UI text are covered; others are tried with the main font and Han fallback (fontique always appends it), else the main font's .notdef.

/// Script of a code point; None for common characters such as Latin, digits and punctuation (the main font handles them).
pub fn script_of(cp: u32) -> Option<[u8; 4]> {
    const T: &[(u32, u32, &[u8; 4])] = &[
        (0x0370, 0x03ff, b"Grek"),
        (0x0400, 0x052f, b"Cyrl"),
        (0x0530, 0x058f, b"Armn"),
        (0x0590, 0x05ff, b"Hebr"),
        (0x0600, 0x06ff, b"Arab"),
        (0x0700, 0x074f, b"Syrc"),
        (0x0750, 0x077f, b"Arab"),
        (0x0780, 0x07bf, b"Thaa"),
        (0x08a0, 0x08ff, b"Arab"),
        (0x0900, 0x097f, b"Deva"),
        (0x0980, 0x09ff, b"Beng"),
        (0x0a00, 0x0a7f, b"Guru"),
        (0x0a80, 0x0aff, b"Gujr"),
        (0x0b00, 0x0b7f, b"Orya"),
        (0x0b80, 0x0bff, b"Taml"),
        (0x0c00, 0x0c7f, b"Telu"),
        (0x0c80, 0x0cff, b"Knda"),
        (0x0d00, 0x0d7f, b"Mlym"),
        (0x0d80, 0x0dff, b"Sinh"),
        (0x0e00, 0x0e7f, b"Thai"),
        (0x0e80, 0x0eff, b"Laoo"),
        (0x0f00, 0x0fff, b"Tibt"),
        (0x1000, 0x109f, b"Mymr"),
        (0x10a0, 0x10ff, b"Geor"),
        (0x1100, 0x11ff, b"Hang"),
        (0x1200, 0x139f, b"Ethi"),
        (0x13a0, 0x13ff, b"Cher"),
        (0x1780, 0x17ff, b"Khmr"),
        (0x1f00, 0x1fff, b"Grek"),
        (0x2e80, 0x2fdf, b"Hani"),
        (0x3000, 0x303f, b"Hani"),
        (0x3040, 0x309f, b"Hira"),
        (0x30a0, 0x30ff, b"Kana"),
        (0x3100, 0x312f, b"Bopo"),
        (0x3130, 0x318f, b"Hang"),
        (0x3190, 0x31bf, b"Hani"),
        (0x31f0, 0x31ff, b"Kana"),
        (0x3200, 0x33ff, b"Hani"),
        (0x3400, 0x4dbf, b"Hani"),
        (0x4e00, 0x9fff, b"Hani"),
        (0xa960, 0xa97f, b"Hang"),
        (0xac00, 0xd7ff, b"Hang"),
        (0xf900, 0xfaff, b"Hani"),
        (0xfb1d, 0xfb4f, b"Hebr"),
        (0xfb50, 0xfdff, b"Arab"),
        (0xfe30, 0xfe4f, b"Hani"),
        (0xfe70, 0xfeff, b"Arab"),
        (0xff00, 0xffef, b"Hani"),
        (0x1b000, 0x1b16f, b"Kana"),
        (0x20000, 0x3ffff, b"Hani"),
    ];
    // The table is sorted by start: binary search for the last start ≤ cp.
    let i = T.partition_point(|&(a, _, _)| a <= cp);
    let &(a, b, s) = T.get(i.checked_sub(1)?)?;
    (a <= cp && cp <= b).then_some(*s)
}

/// The writing system that ends a shaping run before another one; None goes with what is beside it (marks, digits, punctuation).
/// Japanese and Chinese mix Han, kana and bopomofo in one run.
pub fn run_script(cp: u32) -> Option<[u8; 4]> {
    if extends(cp) || matches!(cp, 0x0964 | 0x0965) {
        return None;
    }
    if matches!(cp, 0x41..=0x5a | 0x61..=0x7a | 0xc0..=0xd6 | 0xd8..=0xf6 | 0xf8..=0x24f) {
        return Some(*b"Latn");
    }
    script_of(cp).map(|s| if matches!(&s, b"Hira" | b"Kana" | b"Bopo") { *b"Hani" } else { s })
}

/// Code points with emoji presentation by default (roughly the Emoji_Presentation ranges): look for an emoji font first.
pub fn is_emoji(cp: u32) -> bool {
    matches!(cp, 0x1f000..=0x1faff | 0x1fc00..=0x1fcff | 0x231a..=0x231b | 0x23e9..=0x23f3 | 0x25fd..=0x25fe | 0x2614..=0x2615 | 0x2648..=0x2653 | 0x267f | 0x2693 | 0x26a1 | 0x26aa..=0x26ab | 0x26bd..=0x26be | 0x26c4..=0x26c5 | 0x26ce | 0x26d4 | 0x26ea | 0x26f2..=0x26f5 | 0x26fa | 0x26fd | 0x2705 | 0x270a..=0x270b | 0x2728 | 0x274c | 0x274e | 0x2753..=0x2755 | 0x2757 | 0x2795..=0x2797 | 0x27b0 | 0x27bf | 0x2b1b..=0x2b1c | 0x2b50 | 0x2b55)
}

/// Code points that join the previous character and are shaped with its font: combining marks, ZWJ / ZWNJ, variation selectors, emoji skin tone modifiers, tag characters.
pub fn extends(cp: u32) -> bool {
    matches!(cp, 0x0300..=0x036f | 0x0483..=0x0489 | 0x0591..=0x05bd | 0x0610..=0x061a | 0x064b..=0x065f | 0x0670 | 0x06d6..=0x06dc | 0x06df..=0x06e4 | 0x06e7..=0x06e8 | 0x06ea..=0x06ed | 0x1ab0..=0x1aff | 0x1dc0..=0x1dff | 0x200c..=0x200d | 0x20d0..=0x20ff | 0x302a..=0x302f | 0x3099..=0x309a | 0xfe00..=0xfe0f | 0xfe20..=0xfe2f | 0x1f3fb..=0x1f3ff | 0xe0020..=0xe007f | 0xe0100..=0xe01ef)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classifies_code_points() {
        assert_eq!(script_of('a' as u32), None);
        assert_eq!(script_of('汉' as u32), Some(*b"Hani"));
        assert_eq!(script_of('あ' as u32), Some(*b"Hira"));
        assert_eq!(script_of('한' as u32), Some(*b"Hang"));
        assert_eq!(script_of('Ж' as u32), Some(*b"Cyrl"));
        assert_eq!(script_of('م' as u32), Some(*b"Arab"));
        assert_eq!(script_of(0x20b9f), Some(*b"Hani"));
        assert_eq!(script_of(0x40000), None);
        assert!(is_emoji(0x1f600) && !is_emoji('a' as u32));
        assert!(extends(0x301) && extends(0x200d) && extends(0xfe0f) && !extends('a' as u32));
    }
}
