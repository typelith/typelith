//! ECMA-402 digit options and rounding (what SetNumberFormatDigitOptions resolves to; ToRawFixed / ToRawPrecision of FormatNumericToString).
//! Reading and validating options is on the TS side (packages/std/src/intl/number.ts); this takes resolved numbers.
use fixed_decimal::{Decimal, RoundingIncrement, SignedRoundingMode, UnsignedRoundingMode};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RoundingType {
    FractionDigits,
    SignificantDigits,
    MorePrecision,
    LessPrecision,
}

#[derive(Clone, Copy, Debug)]
pub struct Digits {
    pub min_int: u8,
    pub min_frac: u8,
    pub max_frac: u8,
    pub min_sig: u8,
    pub max_sig: u8,
    pub rounding_type: RoundingType,
    /// 1, 2, 5, 10, 20, 25, 50, 100, …, 5000
    pub increment: u32,
    /// ECMA-402 names: ceil floor expand trunc halfCeil halfFloor halfExpand halfTrunc halfEven
    pub mode: SignedRoundingMode,
    pub strip_if_integer: bool,
}

impl Default for Digits {
    fn default() -> Self {
        Digits {
            min_int: 1,
            min_frac: 0,
            max_frac: 3,
            min_sig: 1,
            max_sig: 21,
            rounding_type: RoundingType::FractionDigits,
            increment: 1,
            mode: SignedRoundingMode::Unsigned(UnsignedRoundingMode::HalfExpand),
            strip_if_integer: false,
        }
    }
}

pub fn rounding_mode(name: &str) -> Option<SignedRoundingMode> {
    use UnsignedRoundingMode as U;
    Some(match name {
        "ceil" => SignedRoundingMode::Ceil,
        "floor" => SignedRoundingMode::Floor,
        "expand" => SignedRoundingMode::Unsigned(U::Expand),
        "trunc" => SignedRoundingMode::Unsigned(U::Trunc),
        "halfCeil" => SignedRoundingMode::HalfCeil,
        "halfFloor" => SignedRoundingMode::HalfFloor,
        "halfExpand" => SignedRoundingMode::Unsigned(U::HalfExpand),
        "halfTrunc" => SignedRoundingMode::Unsigned(U::HalfTrunc),
        "halfEven" => SignedRoundingMode::Unsigned(U::HalfEven),
        _ => return None,
    })
}

/// Magnitude of a number (position of the most significant non-zero digit; 0 is 0)
pub(crate) fn magnitude(d: &Decimal) -> i16 {
    if d.absolute.is_zero() {
        0
    } else {
        d.absolute.nonzero_magnitude_start()
    }
}

impl Digits {
    /// Rounds and pads with zeros by the options (no display beyond minimumIntegerDigits: grouping and sign belong to the formatter)
    pub fn apply(&self, x: &Decimal) -> Decimal {
        let mut d = match self.rounding_type {
            RoundingType::FractionDigits => self.raw_fixed(x).0,
            RoundingType::SignificantDigits => self.raw_precision(x).0,
            RoundingType::MorePrecision | RoundingType::LessPrecision => {
                let (s, sm) = self.raw_precision(x);
                let (f, fm) = self.raw_fixed(x);
                let pick_s = if self.rounding_type == RoundingType::MorePrecision { sm <= fm } else { sm > fm };
                if pick_s {
                    s
                } else {
                    f
                }
            }
        };
        if self.strip_if_integer && d.absolute.nonzero_magnitude_end() >= 0 {
            d.absolute.trim_end();
        }
        d.absolute.pad_start(self.min_int as i16);
        d
    }

    /// ToRawFixed: round to -maxFrac (with increment), strip trailing zeros beyond minFrac. Returns (result, rounding position)
    fn raw_fixed(&self, x: &Decimal) -> (Decimal, i16) {
        let mut pos = -(self.max_frac as i16);
        let mut inc = self.increment.max(1);
        while inc.is_multiple_of(10) {
            inc /= 10;
            pos += 1;
        }
        let incr = match inc {
            2 => RoundingIncrement::MultiplesOf2,
            5 => RoundingIncrement::MultiplesOf5,
            25 => RoundingIncrement::MultiplesOf25,
            _ => RoundingIncrement::MultiplesOf1,
        };
        let mut d = x.clone();
        d.round_with_mode_and_increment(pos, self.mode, incr);
        d.absolute.trim_end();
        d.absolute.pad_end(-(self.min_frac as i16));
        (d, -(self.max_frac as i16))
    }

    /// ToRawPrecision: keep maxSig significant digits, strip trailing zeros beyond minSig. Returns (result, rounding position)
    fn raw_precision(&self, x: &Decimal) -> (Decimal, i16) {
        let e = magnitude(x);
        let pos = e - self.max_sig as i16 + 1;
        let mut d = x.clone();
        d.round_with_mode(pos, self.mode);
        d.absolute.trim_end();
        let e2 = magnitude(&d);
        d.absolute.pad_end(e2 - self.min_sig as i16 + 1);
        (d, pos)
    }
}
