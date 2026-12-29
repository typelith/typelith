use super::*;
use crate::text::{case, encoding};
use std::io::{BufRead, BufReader};
use std::process::{Command, Stdio};
use std::vec::Vec;

#[test]
fn integer_decimal_boundaries() {
    for (n, text) in [
        (-0.0, "0"),
        (4294967295.0, "4294967295"),
        (-4294967295.0, "-4294967295"),
        (4294967296.0, "4294967296"),
        (-4294967295.5, "-4294967295.5"),
    ] {
        let mut out = [0; MAX_SHORTEST_LEN];
        assert_eq!(to_string(n, &mut out[..text.len()]), Ok(text));
        assert_eq!(to_string(n, &mut out[..text.len() - 1]), Err(FormatError::OutputTooSmall));
    }
}

#[test]
fn ranges_and_buffer_sizes() {
    assert_eq!(
        to_string_radix(5.0, 1, &mut [0; 32]),
        Err(FormatError::OutOfRange)
    );
    assert_eq!(
        to_string_radix(f64::NAN, 37, &mut [0; 32]),
        Err(FormatError::OutOfRange)
    );
    assert_eq!(
        to_fixed(f64::NAN, 101, &mut [0; 32]),
        Err(FormatError::OutOfRange)
    );
    assert_eq!(
        to_exponential(1.0, Some(-1), &mut [0; 32]),
        Err(FormatError::OutOfRange)
    );
    assert_eq!(
        to_precision(1.0, Some(0), &mut [0; 32]),
        Err(FormatError::OutOfRange)
    );
    assert_eq!(
        to_exponential(f64::INFINITY, Some(101), &mut [0; 8]),
        Ok("Infinity")
    );
    assert_eq!(to_precision(f64::NAN, Some(0), &mut [0; 3]), Ok("NaN"));

    assert_eq!(
        to_string(1e21, &mut [0; 4]),
        Err(FormatError::OutputTooSmall)
    );
    assert_eq!(to_string(1e21, &mut [0; 5]), Ok("1e+21"));
    assert_eq!(to_fixed(-0.001, 2, &mut [0; 5]), Ok("-0.00"));
    assert_eq!(to_precision(1.0001, Some(2), &mut [0; 3]), Ok("1.0"));
    assert_eq!(to_exponential(-0.0, None, &mut [0; 4]), Ok("0e+0"));
    assert_eq!(to_fixed(999.5, 0, &mut [0; 4]), Ok("1000"));
    assert_eq!(to_fixed(-0.125, 2, &mut [0; 5]), Ok("-0.13"));

    let mut out = [0; MAX_FORMAT_LEN];
    let min = -f64::from_bits(1);
    assert_eq!(
        to_string_radix(min, 2, &mut out[..MAX_FORMAT_LEN - 1]),
        Err(FormatError::OutputTooSmall)
    );
    let binary = to_string_radix(min, 2, &mut out).unwrap().as_bytes();
    assert_eq!(binary.len(), MAX_FORMAT_LEN);
    assert_eq!(&binary[..3], b"-0.");
    assert!(binary[3..MAX_FORMAT_LEN - 1]
        .iter()
        .all(|&digit| digit == b'0'));
    assert_eq!(binary[MAX_FORMAT_LEN - 1], b'1');
}

#[test]
fn long_exponent_and_near_midpoint() {
    // An exponent beyond fast-float2's internal limit cancels a long mantissa.
    for input in [
        std::format!("0.{}125e1000009", "0".repeat(1_000_008)),
        std::format!("125{}e-1000010", "0".repeat(1_000_008)),
    ] {
        assert_eq!(from_string(NumberText::Utf8(input.as_bytes())), 1.25);
        let wide: Vec<_> = input.encode_utf16().collect();
        assert_eq!(from_string(NumberText::Utf16(&wide)), 1.25);
    }
    let midpoint = "1.00000000000000011102230246251565404236316680908203125";
    let above = std::format!("{midpoint}{}1", "0".repeat(1024));
    let tie = std::format!("{midpoint}{}", "0".repeat(1024));
    assert_eq!(from_string(NumberText::Utf8(tie.as_bytes())), 1.0);
    assert_eq!(
        from_string(NumberText::Utf8(above.as_bytes())),
        1.0 + f64::EPSILON
    );
}

#[test]
fn parses_negative_zero_as_v8() {
    // Number / parseFloat / parseInt keep the sign of a negative zero, also one produced by underflow (C1-4).
    let negative_zero = (-0.0f64).to_bits();
    for input in [b"-0".as_slice(), b"-.0", b"-1e-9999"] {
        let text = NumberText::Utf8(input);
        assert_eq!(from_string(text).to_bits(), negative_zero);
        assert_eq!(parse_float(text).to_bits(), negative_zero);
    }
    assert_eq!(parse_int(NumberText::Utf8(b" -0tail"), 10).to_bits(), negative_zero);
    assert_eq!(parse_float(NumberText::Utf8(b"0")).to_bits(), 0);
}

fn decode_units(encoded: &str) -> Vec<u16> {
    if encoded.is_empty() {
        return Vec::new();
    }
    encoded
        .split(',')
        .map(|unit| unit.parse().unwrap())
        .collect()
}

fn decode_bits(encoded: &str) -> f64 {
    if encoded == "NaN" {
        return f64::NAN;
    }
    let (high, low) = encoded.split_once(',').unwrap();
    let high: u32 = high.parse().unwrap();
    let low: u32 = low.parse().unwrap();
    f64::from_bits((u64::from(high) << 32) | u64::from(low))
}

fn normalize_bits(value: f64) -> u64 {
    if value.is_nan() {
        f64::NAN.to_bits()
    } else {
        value.to_bits()
    }
}

#[derive(Default)]
struct LegacyDifferences {
    nul: usize,
    long_decimal: usize,
}

impl LegacyDifferences {
    fn record(&mut self, method: &str, units: &[u16], rust: f64, legacy: f64) -> bool {
        if method == "Number" && units == [0] && rust.is_nan() && legacy.to_bits() == 0 {
            self.nul += 1;
        } else if method != "parseInt"
            && rust.is_finite()
            && rust.abs() >= f64::from_bits((1023 + 128) << 52)
            && legacy.abs() <= f64::from_bits((1023 + 128) << 52)
            && rust.is_sign_negative() == legacy.is_sign_negative()
            && units.contains(&u16::from(b'.'))
            && units.contains(&u16::from(b'e'))
        {
            // Legacy decimalToDouble stores the long-division quotient in
            // two u64s. For these long decimals it loses high quotient bits.
            self.long_decimal += 1;
        } else {
            return false;
        }
        true
    }
}

fn check_oracle(reader: impl BufRead, legacy: bool) {
    let mut out = [0; MAX_FORMAT_LEN];
    let mut entries = 0;
    let mut differences = 0;
    let mut legacy_diffs = LegacyDifferences::default();
    for line in reader.lines() {
        let line = line.unwrap();
        let mut fields = line.split('\t');
        let kind = fields.next().unwrap();
        let input = fields.next().unwrap();
        let mut compare = |method: &str, actual: &str, expected: &str| {
            if actual != expected {
                differences += 1;
                if differences <= 20 {
                    let prefix = &input[..input.len().min(80)];
                    std::eprintln!("{method} {prefix}: Rust {actual:?}, oracle {expected:?}");
                }
            }
        };
        match kind {
            "decimal" => compare(
                "toString",
                to_string(decode_bits(input), &mut out).unwrap(),
                fields.next().unwrap(),
            ),
            "radix" => {
                let radix: i32 = fields.next().unwrap().parse().unwrap();
                compare(
                    "radix",
                    to_string_radix(decode_bits(input), radix, &mut out).unwrap(),
                    fields.next().unwrap(),
                );
            }
            "precision" => {
                let digits: i32 = fields.next().unwrap().parse().unwrap();
                let x = decode_bits(input);
                compare(
                    "toFixed",
                    to_fixed(x, digits, &mut out).unwrap(),
                    fields.next().unwrap(),
                );
                compare(
                    "toPrecision",
                    to_precision(x, Some(digits.max(1)), &mut out).unwrap(),
                    fields.next().unwrap(),
                );
                compare(
                    "toExponential",
                    to_exponential(x, Some(digits), &mut out).unwrap(),
                    fields.next().unwrap(),
                );
                compare(
                    "shortest exponential",
                    to_exponential(x, None, &mut out).unwrap(),
                    fields.next().unwrap(),
                );
            }
            "parse" => {
                let units = decode_units(input);
                let mut bytes = std::vec![0; encoding::utf8_len(&units)];
                encoding::utf16_to_utf8(&units, &mut bytes).unwrap();
                let radix: i32 = fields.next().unwrap().parse().unwrap();
                for (name, expected) in [
                    ("Number", fields.next().unwrap()),
                    ("parseFloat", fields.next().unwrap()),
                    ("parseInt", fields.next().unwrap()),
                ] {
                    let parse = |text| match name {
                        "Number" => from_string(text),
                        "parseFloat" => parse_float(text),
                        _ => parse_int(text, radix),
                    };
                    let narrow = normalize_bits(parse(NumberText::Utf8(&bytes)));
                    let wide = normalize_bits(parse(NumberText::Utf16(&units)));
                    assert_eq!(wide, narrow, "{name} UTF-8/UTF-16 disagree on {input}");
                    let expected = decode_bits(expected);
                    // Node's signed zeros are kept (the old "one zero" deviation is retired, C1-4).
                    let want = normalize_bits(expected);
                    if narrow != want {
                        if legacy
                            && legacy_diffs.record(
                                name,
                                &units,
                                f64::from_bits(narrow),
                                f64::from_bits(want),
                            )
                        {
                            continue;
                        }
                        let actual = std::format!("{narrow:016x}");
                        let expected = std::format!("{want:016x}");
                        compare(name, &actual, &expected);
                    }
                }
            }
            "case" => {
                let units = decode_units(input);
                let mut mapped = [0; 64];
                let upper = case::to_upper(&units, &mut mapped).unwrap();
                assert_eq!(&mapped[..upper], decode_units(fields.next().unwrap()));
                let lower = case::to_lower(&units, &mut mapped).unwrap();
                assert_eq!(&mapped[..lower], decode_units(fields.next().unwrap()));
            }
            other => panic!("unknown oracle record {other}"),
        }
        assert!(fields.next().is_none());
        entries += 1;
    }
    std::eprintln!("compared {entries} oracle records, {differences} unexpected differences");
    if legacy {
        std::eprintln!(
            "legacy parse differences: {} NUL, {} long decimals",
            legacy_diffs.nul,
            legacy_diffs.long_decimal,
        );
    }
    assert!(entries > 80_000, "oracle output was truncated");
    assert_eq!(differences, 0, "runtime differs from oracle");
}

#[test]
fn differential_number_and_case() {
    let source = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/number-oracle.ts");
    let mut node = Command::new("node")
        .arg(source)
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let stdout = node.stdout.take().unwrap();
    // Read to EOF before waiting for the process so it can drain the pipe.
    let result = std::panic::catch_unwind(|| check_oracle(BufReader::new(stdout), false));
    assert!(node.wait().unwrap().success());
    if let Err(err) = result {
        std::panic::resume_unwind(err);
    }

    if let Some(path) = std::env::var_os("LITH_LANE_E_ORACLE") {
        check_oracle(BufReader::new(std::fs::File::open(path).unwrap()), true);
    }
}
