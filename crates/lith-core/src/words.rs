//! A variable that holds a list of words: `LITH_GC=stress,verify-stack=64`. This is part of every program, so it stays small.
use std::string::String;

pub struct Words(String);

impl Words {
    /// `known`: the words with a space between, and `=` at the end of one that takes a value. Another word gets one line and has no effect.
    pub fn read(name: &str, known: &str) -> Words {
        let text = std::env::var_os(name).map_or(String::new(), |text| text.to_string_lossy().into_owned());
        for item in text.split(',') {
            let word = item.find('=').map_or(item, |at| &item[..=at]);
            if !item.is_empty() && !known.split(' ').any(|k| k == word) {
                eprintln!("lith: {name}: unknown word \"{item}\"; it knows {known}");
            }
        }
        Words(text)
    }
    pub fn has(&self, word: &str) -> bool {
        self.value(word).is_some()
    }
    #[inline(never)]
    pub fn value(&self, word: &str) -> Option<&str> {
        self.0.split(',').find_map(|item| item.strip_prefix(word).filter(|rest| rest.is_empty() || word.ends_with('=')))
    }
    pub fn number(&self, word: &str) -> Option<u32> {
        let value = self.value(word)?;
        let number = value.parse().ok();
        if number.is_none() { eprintln!("lith: {word}{value} needs a whole number"); }
        number
    }
}

#[cfg(test)]
mod tests {
    use super::Words;

    #[test]
    fn a_word_counts_only_as_it_is_known() {
        let set = Words("stress,pad=12,dump=/a=b,,near,trace=1,pad=x".into());
        assert!(set.has("stress") && !set.has("near-trap") && !set.has("trace") && !set.has("pad"));
        assert_eq!((set.number("pad="), set.value("dump=")), (Some(12), Some("/a=b")));
        assert_eq!(Words("pad=1x".into()).number("pad="), None);
        assert!(!Words(std::string::String::new()).has("stress"));
    }
}
