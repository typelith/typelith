use super::*;
use std::vec::Vec;

#[test]
fn contextual_sigma_expansions_and_lone_surrogates() {
    for (input, expected) in [
        ("Σ", "σ"),
        ("ΑΣ", "ας"),
        ("ΑΣΑ", "ασα"),
        ("A\u{345}Σ\u{345}", "a\u{345}ς\u{345}"),
        ("A\u{345}Σ\u{345}B", "a\u{345}σ\u{345}b"),
        ("\u{345}Σ", "\u{345}σ"),
        ("A.Σ", "a.ς"),
        ("A:Σ-A", "a:ς-a"),
        ("A Σ", "a σ"),
        ("𐐀ΣΣ", "𐐨σς"),
        ("İΣ", "i\u{307}ς"),
    ] {
        let input: Vec<_> = input.encode_utf16().collect();
        let expected: Vec<_> = expected.encode_utf16().collect();
        let mut actual = [0; 16];
        let len = to_lower(&input, &mut actual).unwrap();
        assert_eq!(&actual[..len], expected);
    }

    let input = [0xd800, b'a' as u16, 0x00df, 0xfb03, 0xdfff];
    let mut actual = [0; 8];
    assert_eq!(upper_len(&input), 8);
    assert_eq!(to_upper(&input, &mut actual), Some(8));
    assert_eq!(actual, [0xd800, 65, 83, 83, 70, 70, 73, 0xdfff]);
    assert_eq!(lower_len(&[0x0130]), 2);
    actual.fill(0);
    assert_eq!(to_upper(&input, &mut actual[..3]), None);
    assert_eq!(actual[..3], [0xd800, 65, 0]);
}
