//! A variable that holds a list of words: `LITH_GC=stress,verify-stack=64`.
use std::{string::String, vec::Vec};

pub struct Words(Vec<(&'static str, String)>);

impl Words {
    /// `known`: the words, with `=` at the end of one that takes a value. A word that is not among them gets one line and has no effect.
    pub fn read(name: &str, known: &'static [&'static str]) -> Words {
        std::env::var_os(name).map_or(Words(Vec::new()), |text| Words::parse(name, &text.to_string_lossy(), known))
    }
    fn parse(name: &str, text: &str, known: &'static [&'static str]) -> Words {
        Words(text.split(',').filter(|item| !item.is_empty()).filter_map(|item| {
            let (word, value) = item.split_at(item.find('=').map_or(item.len(), |at| at + 1));
            let found = known.iter().find(|k| **k == word);
            if found.is_none() { eprintln!("lith: {name}: unknown word {item:?}; it knows {}", known.join(", ")); }
            found.map(|k| (*k, value.into()))
        }).collect())
    }
    pub fn has(&self, word: &str) -> bool {
        self.value(word).is_some()
    }
    pub fn value(&self, word: &str) -> Option<&str> {
        self.0.iter().find(|(k, _)| *k == word).map(|(_, value)| value.as_str())
    }
    pub fn number(&self, word: &str) -> Option<u32> {
        let value = self.value(word)?;
        value.parse().map_err(|_| eprintln!("lith: {word}{value} needs a whole number")).ok()
    }
}

#[cfg(test)]
mod tests {
    use super::Words;

    #[test]
    fn a_word_counts_only_as_it_is_known() {
        let set = Words::parse("X", "stress,pad=12,dump=/a=b,,pad,stress=1,near", &["stress", "pad=", "dump=", "near-trap"]);
        assert!(set.has("stress") && !set.has("near-trap"));
        assert_eq!((set.number("pad="), set.value("dump=")), (Some(12), Some("/a=b")));
        assert_eq!(set.0.len(), 3, "a missing or an extra value and a part of a word are unknown");
        assert_eq!(Words::parse("X", "pad=1x", &["pad="]).number("pad="), None);
    }
}
