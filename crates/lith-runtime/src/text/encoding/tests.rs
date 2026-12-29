use super::*;

#[test]
fn all_code_points_round_trip() {
    let mut units = [0; 2];
    let mut bytes = [0; 4];
    for cp in 0..=0x10ffff {
        let len = if cp < 0x10000 {
            units[0] = cp as u16;
            1
        } else {
            units[0] = 0xd800 + ((cp - 0x10000) >> 10) as u16;
            units[1] = 0xdc00 + ((cp - 0x10000) & 0x3ff) as u16;
            2
        };
        let input = &units[..len];
        assert_eq!(code_point_at(input, 0), Some((cp, len)));
        assert_eq!(code_point_before(input, len), Some((cp, len)));
        assert_eq!(is_ascii_units(input), cp < 128);
        let width = utf16_to_utf8(input, &mut bytes).unwrap();
        assert_eq!(utf8_len(input), width);
        let encoded = &bytes[..width];
        assert_eq!(is_ascii_bytes(encoded), cp < 128);
        if let Some(ch) = char::from_u32(cp) {
            assert_eq!(encoded, ch.encode_utf8(&mut [0; 4]).as_bytes());
        } else {
            assert_eq!(
                encoded,
                [
                    0xed,
                    0x80 | ((cp >> 6) & 0x3f) as u8,
                    0x80 | (cp & 0x3f) as u8
                ]
            );
        }
        assert_eq!(utf16_len(encoded), Ok(len));
        let mut decoded = [0; 2];
        assert_eq!(utf8_to_utf16(encoded, &mut decoded), Ok(len));
        assert_eq!(&decoded[..len], input);
    }
}

#[test]
fn boundaries_and_malformed_utf8() {
    let input = [0xdc00, 0xd800, 0xd83d, 0xde00, 0xdfff];
    assert_eq!(code_point_at(&input, 3), Some((0xde00, 1)));
    assert_eq!(code_point_before(&input, 3), Some((0xd83d, 1)));
    assert_eq!(code_point_at(&input, 5), None);
    assert_eq!(code_point_before(&input, 6), None);
    assert_eq!(code_point_before(&input, 0), None);

    let mut bytes = [0xfe; 13];
    assert_eq!(utf16_to_utf8(&input, &mut bytes), Some(13));
    let mut units = [0; 5];
    assert_eq!(utf8_to_utf16(&bytes, &mut units), Ok(5));
    assert_eq!(units, input);
    assert_eq!(
        utf8_to_utf16(&bytes, &mut units[..3]),
        Err(DecodeError::OutputTooSmall)
    );
    assert_eq!(utf16_to_utf8(&input, &mut bytes[..9]), None);

    for invalid in [
        &b"a\x80"[..],
        b"a\xc0\x80",
        b"a\xe0\x9f\xbf",
        b"a\xf0\x8f\xbf\xbf",
        b"a\xf4\x90\x80\x80",
        b"a\xf5\x80\x80\x80",
        b"a\xe2\x82",
        b"a\xe2b\xac",
    ] {
        assert_eq!(utf16_len(invalid), Err(InvalidUtf8(1)));
        assert_eq!(
            utf8_to_utf16(invalid, &mut units),
            Err(DecodeError::InvalidUtf8(InvalidUtf8(1)))
        );
    }
}
