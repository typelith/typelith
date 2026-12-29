//! Family tables of Linux and Windows: generic families and fallback chains by (script, language). Only candidate lists: registration keeps the families present on the machine, and order is priority.
//! Android's chains come from fonts.xml (android.rs), not these tables.
//!
//! Han has five tables by language (fontique's FallbackKey normalization): default (simplified Chinese), zh-TW, zh-HK (and zh-MO), ja, ko; each lists fonts of its language first
//! and then the others (when a character is missing from the language's fonts, another CJK font is better than a box). Kana follows ja, hangul ko, bopomofo zh-TW.

use super::{Discovery, FaceRef};
use fontique::GenericFamily;

pub struct Table {
    pub generic: &'static [(GenericFamily, &'static [&'static str])],
    pub sc: &'static [&'static str],
    pub tc: &'static [&'static str],
    pub hk: &'static [&'static str],
    pub ja: &'static [&'static str],
    pub ko: &'static [&'static str],
    /// Other scripts (independent of language).
    pub scripts: &'static [(&'static [u8; 4], &'static [&'static str])],
}

const SANS_LINUX: &[&str] = &["Noto Sans", "DejaVu Sans", "Liberation Sans", "Cantarell", "Ubuntu", "Roboto", "Open Sans", "FreeSans"];
const MONO_LINUX: &[&str] = &["Noto Sans Mono", "DejaVu Sans Mono", "Liberation Mono", "Ubuntu Mono", "Cascadia Mono", "FreeMono", "Noto Sans Mono CJK SC", "Noto Sans Mono CJK JP"];
const SERIF_LINUX: &[&str] = &["Noto Serif", "DejaVu Serif", "Liberation Serif", "FreeSerif"];
const EMOJI_LINUX: &[&str] = &["Noto Color Emoji", "Twemoji", "Twitter Color Emoji", "JoyPixels", "Symbola"];

pub const LINUX: Table = Table {
    generic: &[
        (GenericFamily::SansSerif, SANS_LINUX),
        (GenericFamily::SystemUi, SANS_LINUX),
        (GenericFamily::Monospace, MONO_LINUX),
        (GenericFamily::UiMonospace, MONO_LINUX),
        (GenericFamily::Serif, SERIF_LINUX),
        (GenericFamily::Emoji, EMOJI_LINUX),
    ],
    sc: &["Noto Sans CJK SC", "Noto Sans SC", "Source Han Sans SC", "Source Han Sans CN", "WenQuanYi Micro Hei", "WenQuanYi Zen Hei", "Droid Sans Fallback", "AR PL UMing CN"],
    tc: &["Noto Sans CJK TC", "Noto Sans TC", "Source Han Sans TC", "Source Han Sans TW", "AR PL UMing TW"],
    hk: &["Noto Sans CJK HK", "Noto Sans HK", "Source Han Sans HC", "Source Han Sans HK", "AR PL UMing HK"],
    ja: &["Noto Sans CJK JP", "Noto Sans JP", "Source Han Sans JP", "Source Han Sans", "IPAGothic", "IPAexGothic", "TakaoGothic", "VL Gothic"],
    ko: &["Noto Sans CJK KR", "Noto Sans KR", "Source Han Sans KR", "Source Han Sans K", "NanumGothic", "UnDotum", "Baekmuk Gulim"],
    scripts: &[
        (b"Arab", &["Noto Sans Arabic", "Noto Naskh Arabic", "Noto Sans Arabic UI", "DejaVu Sans", "Amiri", "KacstOne", "FreeSerif"]),
        (b"Hebr", &["Noto Sans Hebrew", "DejaVu Sans", "FreeSans"]),
        (b"Thai", &["Noto Sans Thai", "Noto Sans Thai UI", "Loma", "Garuda"]),
        (b"Deva", &["Noto Sans Devanagari", "Lohit Devanagari", "FreeSans"]),
        (b"Grek", &["Noto Sans", "DejaVu Sans"]),
        (b"Cyrl", &["Noto Sans", "DejaVu Sans"]),
        (b"Armn", &["Noto Sans Armenian", "DejaVu Sans"]),
        (b"Geor", &["Noto Sans Georgian", "DejaVu Sans"]),
        (b"Ethi", &["Noto Sans Ethiopic", "Abyssinica SIL"]),
        (b"Beng", &["Noto Sans Bengali", "Lohit Bengali", "FreeSans"]),
        (b"Guru", &["Noto Sans Gurmukhi", "Lohit Gurmukhi", "FreeSans"]),
        (b"Gujr", &["Noto Sans Gujarati", "Lohit Gujarati", "FreeSans"]),
        (b"Orya", &["Noto Sans Oriya", "Lohit Odia", "FreeSans"]),
        (b"Taml", &["Noto Sans Tamil", "Lohit Tamil", "FreeSans"]),
        (b"Telu", &["Noto Sans Telugu", "Lohit Telugu", "FreeSans"]),
        (b"Knda", &["Noto Sans Kannada", "Lohit Kannada", "FreeSans"]),
        (b"Mlym", &["Noto Sans Malayalam", "Lohit Malayalam", "FreeSerif"]),
        (b"Sinh", &["Noto Sans Sinhala", "LKLUG", "FreeSerif"]),
        (b"Laoo", &["Noto Sans Lao", "Phetsarath OT", "DejaVu Sans"]),
        (b"Tibt", &["Noto Serif Tibetan", "Jomolhari", "Tibetan Machine Uni"]),
        (b"Mymr", &["Noto Sans Myanmar", "Padauk"]),
        (b"Khmr", &["Noto Sans Khmer", "Khmer OS"]),
        (b"Cher", &["Noto Sans Cherokee", "FreeSerif"]),
        (b"Thaa", &["Noto Sans Thaana", "FreeSerif"]),
        (b"Syrc", &["Noto Sans Syriac", "FreeSans"]),
    ],
};

const SANS_WIN: &[&str] = &["Segoe UI", "Segoe UI Variable", "Arial", "Tahoma"];
const MONO_WIN: &[&str] = &["Cascadia Mono", "Consolas", "Courier New", "Lucida Console"];

pub const WINDOWS: Table = Table {
    generic: &[
        (GenericFamily::SansSerif, SANS_WIN),
        (GenericFamily::SystemUi, SANS_WIN),
        (GenericFamily::Monospace, MONO_WIN),
        (GenericFamily::UiMonospace, MONO_WIN),
        (GenericFamily::Serif, &["Times New Roman", "Cambria", "Georgia"]),
        (GenericFamily::Emoji, &["Segoe UI Emoji", "Segoe UI Symbol"]),
    ],
    sc: &["Microsoft YaHei UI", "Microsoft YaHei", "DengXian", "SimSun", "SimHei", "NSimSun"],
    tc: &["Microsoft JhengHei UI", "Microsoft JhengHei", "PMingLiU", "MingLiU"],
    hk: &["Microsoft JhengHei UI", "Microsoft JhengHei", "MingLiU_HKSCS", "PMingLiU"],
    ja: &["Yu Gothic UI", "Yu Gothic", "Meiryo UI", "Meiryo", "MS UI Gothic", "MS Gothic"],
    ko: &["Malgun Gothic", "Gulim", "Dotum", "Batang"],
    scripts: &[
        (b"Arab", &["Segoe UI", "Tahoma", "Arial", "Times New Roman"]),
        (b"Hebr", &["Segoe UI", "Arial", "Tahoma"]),
        (b"Thai", &["Leelawadee UI", "Tahoma"]),
        (b"Deva", &["Nirmala UI", "Mangal"]),
        (b"Grek", &["Segoe UI", "Arial"]),
        (b"Cyrl", &["Segoe UI", "Arial"]),
        (b"Armn", &["Segoe UI", "Sylfaen"]),
        (b"Geor", &["Segoe UI", "Sylfaen"]),
        (b"Ethi", &["Ebrima", "Nyala"]),
        (b"Beng", &["Nirmala UI", "Vrinda"]),
        (b"Guru", &["Nirmala UI", "Raavi"]),
        (b"Gujr", &["Nirmala UI", "Shruti"]),
        (b"Orya", &["Nirmala UI", "Kalinga"]),
        (b"Taml", &["Nirmala UI", "Latha"]),
        (b"Telu", &["Nirmala UI", "Gautami"]),
        (b"Knda", &["Nirmala UI", "Tunga"]),
        (b"Mlym", &["Nirmala UI", "Kartika"]),
        (b"Sinh", &["Nirmala UI", "Iskoola Pota"]),
        (b"Laoo", &["Leelawadee UI", "Lao UI"]),
        (b"Tibt", &["Microsoft Himalaya"]),
        (b"Mymr", &["Myanmar Text"]),
        (b"Khmr", &["Leelawadee UI", "Khmer UI"]),
        (b"Cher", &["Gadugi"]),
        (b"Thaa", &["MV Boli"]),
        (b"Syrc", &["Estrangelo Edessa"]),
    ],
};

fn names(lists: &[&[&str]]) -> Vec<FaceRef> {
    let mut v: Vec<FaceRef> = Vec::new();
    for list in lists {
        for n in *list {
            let r = FaceRef::Family(n.to_string());
            if !v.contains(&r) {
                v.push(r);
            }
        }
    }
    v
}

/// Add a table to the discovery results (candidate lists; registration filters by what the machine has).
pub fn apply(d: &mut Discovery, t: &Table) {
    for (g, list) in t.generic {
        d.push_generic(*g, names(&[list]));
    }
    // Han: its language first, the others after.
    d.push_fallback(*b"Hani", None, names(&[t.sc, t.tc, t.hk, t.ja, t.ko]));
    d.push_fallback(*b"Hani", Some("zh-SG"), names(&[t.sc, t.tc, t.hk, t.ja, t.ko]));
    d.push_fallback(*b"Hani", Some("zh-TW"), names(&[t.tc, t.hk, t.sc, t.ja, t.ko]));
    d.push_fallback(*b"Hani", Some("zh-HK"), names(&[t.hk, t.tc, t.sc, t.ja, t.ko]));
    d.push_fallback(*b"Hani", Some("zh-MO"), names(&[t.hk, t.tc, t.sc, t.ja, t.ko]));
    d.push_fallback(*b"Hani", Some("ja"), names(&[t.ja, t.sc, t.tc, t.hk, t.ko]));
    d.push_fallback(*b"Hani", Some("ko"), names(&[t.ko, t.sc, t.tc, t.hk, t.ja]));
    d.push_fallback(*b"Hira", None, names(&[t.ja, t.sc, t.tc, t.ko]));
    d.push_fallback(*b"Kana", None, names(&[t.ja, t.sc, t.tc, t.ko]));
    d.push_fallback(*b"Hang", None, names(&[t.ko, t.sc, t.tc, t.ja]));
    d.push_fallback(*b"Bopo", None, names(&[t.tc, t.hk, t.sc]));
    for (s, list) in t.scripts {
        d.push_fallback(**s, None, names(&[list]));
    }
}
