//! Intl.PluralRules: select (formats by the digit options before taking operands, ECMA-402 ResolvePlural), selectRange, pluralCategories.
use crate::{Digits, Intl, LocaleInfo};
use fixed_decimal::{Decimal, FloatPrecision};
use icu::plurals::{PluralCategory, PluralOperands, PluralRuleType, PluralRules, PluralRulesWithRanges};

pub struct PluralRulesFmt {
    pub locale: LocaleInfo,
    pub ordinal: bool,
    pub digits: Digits,
    rules: PluralRulesWithRanges<PluralRules>,
}

pub fn category_name(c: PluralCategory) -> &'static str {
    match c {
        PluralCategory::Zero => "zero",
        PluralCategory::One => "one",
        PluralCategory::Two => "two",
        PluralCategory::Few => "few",
        PluralCategory::Many => "many",
        PluralCategory::Other => "other",
    }
}

/// Decimal of a finite number (shortest round-trip form); None when not finite
pub(crate) fn decimal_of(x: f64) -> Option<Decimal> {
    if !x.is_finite() {
        return None;
    }
    // ryu's shortest round-trip form; -0 keeps the minus (number formatting needs "-0"; plural / relative time only look at the magnitude)
    Decimal::try_from_f64(x, FloatPrecision::RoundTrip).ok()
}

impl PluralRulesFmt {
    pub fn new(intl: &Intl, locale: LocaleInfo, ordinal: bool, digits: Digits) -> Result<Self, String> {
        let ty = if ordinal { PluralRuleType::Ordinal } else { PluralRuleType::Cardinal };
        let rules = PluralRulesWithRanges::try_new_unstable(&intl.provider(), (&locale.locale).into(), ty.into())
            .map_err(|e| format!("Intl.PluralRules: {e}"))?;
        Ok(PluralRulesFmt { locale, ordinal, digits, rules })
    }

    fn operands(&self, x: f64) -> Option<PluralOperands> {
        let d = decimal_of(x)?;
        Some(PluralOperands::from(&self.digits.apply(&d)))
    }

    pub fn select(&self, x: f64) -> &'static str {
        match self.operands(x) {
            Some(op) => category_name(self.rules.rules().category_for(op)),
            None => "other",
        }
    }

    pub fn select_range(&self, a: f64, b: f64) -> &'static str {
        // CLDR has no range data for ordinals: ICU4C (V8) takes other for unlisted combinations, ICU4X takes the end category; ordinals follow ICU4C
        if self.ordinal {
            return "other";
        }
        match (self.operands(a), self.operands(b)) {
            (Some(x), Some(y)) => category_name(self.rules.category_for_range(x, y)),
            _ => "other",
        }
    }

    /// resolvedOptions().pluralCategories: in ECMA-402 order zero one two few many other
    pub fn categories(&self) -> Vec<String> {
        let have: Vec<PluralCategory> = self.rules.rules().categories().collect();
        [PluralCategory::Zero, PluralCategory::One, PluralCategory::Two, PluralCategory::Few, PluralCategory::Many, PluralCategory::Other]
            .into_iter()
            .filter(|c| have.contains(c))
            .map(|c| category_name(c).to_string())
            .collect()
    }
}
