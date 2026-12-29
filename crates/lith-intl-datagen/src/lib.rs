//! Data pruning of lith-intl.
//!
//! Input is the full baked data ICU4X ships with its crates (`icu_*_data`, CLDR 49); output is the data package lith-intl reads:
//!
//! ```text
//! b"LITHINTL"  u32 LE version  u32 LE n  n bytes of UTF-8 locale list (comma separated, i.e. lith.locales)  ICU4X postcard blob
//! ```
//!
//! Exports only the families (ancestors + descendants: `en` includes en-GB, en-IN…, `zh-Hans` includes zh, zh-Hans-SG…) of the languages in `locales`, and
//! the data markers of the feature groups listed in `groups`; deduplication follows ICU4X's Maximal (the runtime uses the same fallback data). Fully offline.
extern crate alloc;

use icu_provider::prelude::*;
use icu_provider_export::blob_exporter::BlobExporter;
use icu_provider_export::prelude::*;

/// Magic and version of the data package (checked by lith-intl's `Data::parse`)
pub const MAGIC: &[u8; 8] = b"LITHINTL";
pub const VERSION: u32 = 1;

/// The full baked data, implementing DataProvider + IterableDataProvider for the markers we use
pub struct Baked;

use icu::datetime::provider::names as dtn;
use icu::datetime::provider::semantic_skeletons as dtp;
use icu::datetime::provider::time_zones as tzn;
use icu::decimal::provider as dec;
use icu::experimental::relativetime::provider as rel;
use icu::time::provider as tim;
use icu::experimental::dimension::provider::currency as cur;
use icu::experimental::dimension::provider::percent as pct;
use icu::experimental::dimension::provider::units::categorized_display_names as units;
use icu::locale::fallback::provider as fb;
use icu::locale::provider as loc;
use icu::plurals::provider as plu;
use icu::casemap::provider as cmp;
use icu::collator::provider as col;
use icu::list::provider as lst;
use icu::locale::provider::names as lnm;
use icu::normalizer::provider as nrm;
use icu::segmenter::provider as seg;

// + adds only the registered markers to the group, at its start or end to keep the order of markers.
macro_rules! register_markers {
    (@impl ITER, $provider:ident, $marker:ty) => {
        $provider!(Baked, ITER);
    };
    (@impl singleton, $provider:ident, $marker:ty) => {
        $provider!(Baked);
        impl IterableDataProvider<$marker> for Baked {
            fn iter_ids(&self) -> Result<std::collections::BTreeSet<DataIdentifierCow<'static>>, DataError> {
                Ok([Default::default()].into_iter().collect())
            }
        }
    };
    ($($group:literal {
        $(+ $before:ty,)*
        $($provider:ident($mode:ident) => $marker:ty,)+
        $(+ $after:ty,)*
    })+) => {
        const _: () = {
            use icu_datetime_data::*;
            use icu_decimal_data::*;
            use icu_experimental_data::*;
            use icu_time_data::*;
            use icu_locale_data::*;
            use icu_locale_fallback_data::*;
            use icu_plurals_data::*;
            use icu_collator_data::*;
            use icu_list_data::*;
            use icu_casemap_data::*;
            use icu_segmenter_data::*;
            use icu_normalizer_data::*;
            icu_decimal_data::make_provider!(Baked);
            $($(register_markers!(@impl $mode, $provider, $marker);)+)+
        };

        icu_provider::export::make_exportable_provider!(Baked, [
            $($($marker,)+)+
        ]);

        /// Data markers of a feature group; None for an unknown group
        pub fn markers(group: &str) -> Option<Vec<DataMarkerInfo>> {
            Some(match group {
                $($group => vec![
                    $(<$before>::INFO,)*
                    $(<$marker>::INFO,)+
                    $(<$after>::INFO,)*
                ],)+
                _ => return None,
            })
        }
    };
}

register_markers! {
    // core: fallback and likely subtags (the singleton ITER branch in the generated code misspells BTreeSet, so iterate by hand)
    "core" {
        impl_locale_likely_subtags_language_v1(singleton) => fb::LocaleLikelySubtagsLanguageV1,
        impl_locale_parents_v1(singleton) => fb::LocaleParentsV1,
        impl_locale_likely_subtags_script_region_v1(singleton) => loc::LocaleLikelySubtagsScriptRegionV1,
    }
    "plural" {
        impl_plurals_cardinal_v1(ITER) => plu::PluralsCardinalV1,
        impl_plurals_ordinal_v1(ITER) => plu::PluralsOrdinalV1,
        impl_plurals_ranges_v1(ITER) => plu::PluralsRangesV1,
    }
    "number" {
        + plu::PluralsCardinalV1,
        impl_decimal_symbols_v1(ITER) => dec::DecimalSymbolsV1,
        impl_decimal_digits_v1(ITER) => dec::DecimalDigitsV1,
        impl_decimal_compact_short_v1(ITER) => dec::DecimalCompactShortV1,
        impl_decimal_compact_long_v1(ITER) => dec::DecimalCompactLongV1,
        impl_decimal_percent_v1(ITER) => pct::DecimalPercentV1,
        impl_currency_essentials_v1(ITER) => cur::essentials::CurrencyEssentialsV1,
        impl_currency_symbols_v1(ITER) => cur::symbols::CurrencySymbolsV1,
        impl_currency_patterns_no_currency_v1(ITER) => cur::no_currency::CurrencyPatternsNoCurrencyV1,
        impl_currency_decimal_symbols_v1(ITER) => cur::symbols::CurrencyDecimalSymbolsV1,
        impl_currency_fractions_v1(singleton) => cur::fractions::CurrencyFractionsV1,
        impl_currency_extended_data_v1(ITER) => cur::extended::CurrencyExtendedDataV1,
        impl_currency_patterns_data_v1(ITER) => cur::patterns::CurrencyPatternsDataV1,
        impl_units_names_area_core_v1(ITER) => units::UnitsNamesAreaCoreV1,
        impl_units_names_area_extended_v1(ITER) => units::UnitsNamesAreaExtendedV1,
        impl_units_names_area_outlier_v1(ITER) => units::UnitsNamesAreaOutlierV1,
        impl_units_names_duration_core_v1(ITER) => units::UnitsNamesDurationCoreV1,
        impl_units_names_duration_extended_v1(ITER) => units::UnitsNamesDurationExtendedV1,
        impl_units_names_duration_outlier_v1(ITER) => units::UnitsNamesDurationOutlierV1,
        impl_units_names_length_core_v1(ITER) => units::UnitsNamesLengthCoreV1,
        impl_units_names_length_extended_v1(ITER) => units::UnitsNamesLengthExtendedV1,
        impl_units_names_length_outlier_v1(ITER) => units::UnitsNamesLengthOutlierV1,
        impl_units_names_mass_core_v1(ITER) => units::UnitsNamesMassCoreV1,
        impl_units_names_mass_extended_v1(ITER) => units::UnitsNamesMassExtendedV1,
        impl_units_names_mass_outlier_v1(ITER) => units::UnitsNamesMassOutlierV1,
        impl_units_names_volume_core_v1(ITER) => units::UnitsNamesVolumeCoreV1,
        impl_units_names_volume_extended_v1(ITER) => units::UnitsNamesVolumeExtendedV1,
        impl_units_names_volume_outlier_v1(ITER) => units::UnitsNamesVolumeOutlierV1,
    }
    // datetime (Gregorian; no other calendar is exported) and time zone names
    // datetime group: Gregorian patterns and names, time zone names, IANA identifiers, metazone periods, and the embedded decimal format data
    "datetime" {
        impl_datetime_names_dayperiod_v1(ITER) => dtn::DatetimeNamesDayperiodV1,
        impl_datetime_names_month_gregorian_v1(ITER) => dtn::DatetimeNamesMonthGregorianV1,
        impl_datetime_names_weekday_v1(ITER) => dtn::DatetimeNamesWeekdayV1,
        impl_datetime_names_year_gregorian_v1(ITER) => dtn::DatetimeNamesYearGregorianV1,
        impl_datetime_patterns_date_gregorian_v1(ITER) => dtp::DatetimePatternsDateGregorianV1,
        impl_datetime_patterns_glue_v1(ITER) => dtp::DatetimePatternsGlueV1,
        impl_datetime_patterns_time_v1(ITER) => dtp::DatetimePatternsTimeV1,
        impl_timezone_names_cities_override_v1(ITER) => tzn::TimezoneNamesCitiesOverrideV1,
        impl_timezone_names_cities_root_v1(ITER) => tzn::TimezoneNamesCitiesRootV1,
        impl_timezone_names_essentials_v1(ITER) => tzn::TimezoneNamesEssentialsV1,
        impl_timezone_names_generic_long_v1(ITER) => tzn::TimezoneNamesGenericLongV1,
        impl_timezone_names_generic_short_v1(ITER) => tzn::TimezoneNamesGenericShortV1,
        impl_timezone_names_locations_override_v1(ITER) => tzn::TimezoneNamesLocationsOverrideV1,
        impl_timezone_names_locations_root_v1(ITER) => tzn::TimezoneNamesLocationsRootV1,
        impl_timezone_names_specific_long_v1(ITER) => tzn::TimezoneNamesSpecificLongV1,
        impl_timezone_names_specific_short_v1(ITER) => tzn::TimezoneNamesSpecificShortV1,
        impl_timezone_names_standard_long_v1(ITER) => tzn::TimezoneNamesStandardLongV1,
        impl_timezone_identifiers_iana_core_v1(singleton) => tim::iana::TimezoneIdentifiersIanaCoreV1,
        impl_timezone_identifiers_iana_extended_v1(singleton) => tim::iana::TimezoneIdentifiersIanaExtendedV1,
        impl_timezone_periods_v1(singleton) => tim::TimezonePeriodsV1,
        + dec::DecimalSymbolsV1,
        + dec::DecimalDigitsV1,
    }
    // relative group: 8 units × 3 widths of RelativeTimeFormatter, with number and plural data
    "relative" {
        impl_datetime_relative_year_long_v1(ITER) => rel::DatetimeRelativeYearLongV1,
        impl_datetime_relative_year_short_v1(ITER) => rel::DatetimeRelativeYearShortV1,
        impl_datetime_relative_year_narrow_v1(ITER) => rel::DatetimeRelativeYearNarrowV1,
        impl_datetime_relative_quarter_long_v1(ITER) => rel::DatetimeRelativeQuarterLongV1,
        impl_datetime_relative_quarter_short_v1(ITER) => rel::DatetimeRelativeQuarterShortV1,
        impl_datetime_relative_quarter_narrow_v1(ITER) => rel::DatetimeRelativeQuarterNarrowV1,
        impl_datetime_relative_month_long_v1(ITER) => rel::DatetimeRelativeMonthLongV1,
        impl_datetime_relative_month_short_v1(ITER) => rel::DatetimeRelativeMonthShortV1,
        impl_datetime_relative_month_narrow_v1(ITER) => rel::DatetimeRelativeMonthNarrowV1,
        impl_datetime_relative_week_long_v1(ITER) => rel::DatetimeRelativeWeekLongV1,
        impl_datetime_relative_week_short_v1(ITER) => rel::DatetimeRelativeWeekShortV1,
        impl_datetime_relative_week_narrow_v1(ITER) => rel::DatetimeRelativeWeekNarrowV1,
        impl_datetime_relative_day_long_v1(ITER) => rel::DatetimeRelativeDayLongV1,
        impl_datetime_relative_day_short_v1(ITER) => rel::DatetimeRelativeDayShortV1,
        impl_datetime_relative_day_narrow_v1(ITER) => rel::DatetimeRelativeDayNarrowV1,
        impl_datetime_relative_hour_long_v1(ITER) => rel::DatetimeRelativeHourLongV1,
        impl_datetime_relative_hour_short_v1(ITER) => rel::DatetimeRelativeHourShortV1,
        impl_datetime_relative_hour_narrow_v1(ITER) => rel::DatetimeRelativeHourNarrowV1,
        impl_datetime_relative_minute_long_v1(ITER) => rel::DatetimeRelativeMinuteLongV1,
        impl_datetime_relative_minute_short_v1(ITER) => rel::DatetimeRelativeMinuteShortV1,
        impl_datetime_relative_minute_narrow_v1(ITER) => rel::DatetimeRelativeMinuteNarrowV1,
        impl_datetime_relative_second_long_v1(ITER) => rel::DatetimeRelativeSecondLongV1,
        impl_datetime_relative_second_short_v1(ITER) => rel::DatetimeRelativeSecondShortV1,
        impl_datetime_relative_second_narrow_v1(ITER) => rel::DatetimeRelativeSecondNarrowV1,
        + plu::PluralsCardinalV1,
        + dec::DecimalSymbolsV1,
        + dec::DecimalDigitsV1,
    }
    // collator (the root table, jamo etc. are singletons; NFD data is a singleton)
    "collator" {
        impl_collation_root_v1(singleton) => col::CollationRootV1,
        impl_collation_special_primaries_v1(singleton) => col::CollationSpecialPrimariesV1,
        impl_collation_jamo_v1(singleton) => col::CollationJamoV1,
        impl_collation_tailoring_v1(ITER) => col::CollationTailoringV1,
        impl_collation_diacritics_v1(ITER) => col::CollationDiacriticsV1,
        impl_collation_metadata_v1(ITER) => col::CollationMetadataV1,
        impl_collation_reordering_v1(ITER) => col::CollationReorderingV1,
        impl_normalizer_nfd_data_v1(singleton) => nrm::NormalizerNfdDataV1,
        impl_normalizer_nfd_tables_v1(singleton) => nrm::NormalizerNfdTablesV1,
    }
    // normalize (NFD / NFC / NFKD / NFKC; the NFD rows are the collator's)
    "normalize" {
        + nrm::NormalizerNfdDataV1,
        + nrm::NormalizerNfdTablesV1,
        impl_normalizer_nfkd_data_v1(singleton) => nrm::NormalizerNfkdDataV1,
        impl_normalizer_nfkd_tables_v1(singleton) => nrm::NormalizerNfkdTablesV1,
        impl_normalizer_nfc_v1(singleton) => nrm::NormalizerNfcV1,
    }
    "list" {
        impl_list_and_v1(ITER) => lst::ListAndV1,
        impl_list_or_v1(ITER) => lst::ListOrV1,
        impl_list_unit_v1(ITER) => lst::ListUnitV1,
    }
    "casemap" {
        impl_case_map_v1(singleton) => cmp::CaseMapV1,
    }
    // segmenter (no dictionary or LSTM: CJK, Thai etc. are segmented by rules)
    "segmenter" {
        impl_segmenter_break_grapheme_cluster_v1(singleton) => seg::SegmenterBreakGraphemeClusterV1,
        impl_segmenter_break_word_v1(singleton) => seg::SegmenterBreakWordV1,
        impl_segmenter_break_word_override_v1(ITER) => seg::SegmenterBreakWordOverrideV1,
        impl_segmenter_break_sentence_v1(singleton) => seg::SegmenterBreakSentenceV1,
        impl_segmenter_break_sentence_override_v1(ITER) => seg::SegmenterBreakSentenceOverrideV1,
    }
    // display (names of languages / regions / scripts)
    "display" {
        impl_locale_names_essentials_v1(ITER) => lnm::LocaleNamesEssentialsV1,
        impl_locale_names_language_medium_light_v1(ITER) => lnm::LocaleNamesLanguageMediumLightV1,
        impl_locale_names_language_medium_tiny_v1(ITER) => lnm::LocaleNamesLanguageMediumTinyV1,
        impl_locale_names_language_short_light_v1(ITER) => lnm::LocaleNamesLanguageShortLightV1,
        impl_locale_names_region_medium_light_v1(ITER) => lnm::LocaleNamesRegionMediumLightV1,
        impl_locale_names_region_medium_tiny_v1(ITER) => lnm::LocaleNamesRegionMediumTinyV1,
        impl_locale_names_region_short_light_v1(ITER) => lnm::LocaleNamesRegionShortLightV1,
        impl_locale_names_region_short_tiny_v1(ITER) => lnm::LocaleNamesRegionShortTinyV1,
        impl_locale_names_script_medium_light_v1(ITER) => lnm::LocaleNamesScriptMediumLightV1,
        impl_locale_names_script_medium_tiny_v1(ITER) => lnm::LocaleNamesScriptMediumTinyV1,
        impl_locale_names_script_short_heavy_v1(ITER) => lnm::LocaleNamesScriptShortHeavyV1,
        impl_locale_names_variant_medium_heavy_v1(ITER) => lnm::LocaleNamesVariantMediumHeavyV1,
    }
}

/// Feature groups (the compiler picks them from the `intl` field of the manifest rows of the entries a program uses)
pub const GROUPS: &[&str] = &["core", "plural", "number", "datetime", "relative", "collator", "list", "casemap", "normalize", "segmenter", "display"];

/// Exports the data package for languages and feature groups. `locales` are BCP 47 tags (as in lith.locales), `groups` names from [`GROUPS`] (core is always included).
pub fn export(locales: &[String], groups: &[String]) -> Result<Vec<u8>, String> {
    let mut families = Vec::new();
    for l in locales {
        let fam = DataLocaleFamily::try_from_str(l).map_err(|e| format!("lith.locales: invalid locale {l:?}: {e}"))?;
        families.push(fam);
    }
    let mut infos = std::collections::BTreeSet::new();
    for g in std::iter::once("core").chain(groups.iter().map(String::as_str)) {
        for m in markers(g).ok_or_else(|| format!("unknown Intl data group {g:?}"))? {
            infos.insert(m);
        }
    }
    let fallbacker = icu_locale_fallback::LocaleFallbacker::try_new_unstable(&Baked).map_err(|e| e.to_string())?;
    let mut blob = Vec::new();
    ExportDriver::new(families, DeduplicationStrategy::Maximal.into(), fallbacker)
        .with_markers(infos)
        .export(&Baked, BlobExporter::new_with_sink(Box::new(&mut blob)))
        .map_err(|e| e.to_string())?;
    let header = locales.join(",");
    let mut out = Vec::with_capacity(16 + header.len() + blob.len());
    out.extend_from_slice(MAGIC);
    out.extend_from_slice(&VERSION.to_le_bytes());
    out.extend_from_slice(&(header.len() as u32).to_le_bytes());
    out.extend_from_slice(header.as_bytes());
    out.extend_from_slice(&blob);
    Ok(out)
}
