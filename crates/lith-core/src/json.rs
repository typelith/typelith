//! Offsets always refer to the original WTF-8 byte slice. High word:
//! exclusive byte end for scalars, first token after the subtree for containers.
//! Keys are string tokens immediately preceding their values.
#[derive(Debug)]
pub struct Tape<'a> {
    src: &'a [u8],
    words: std::borrow::Cow<'a, [[u8; 8]]>,
}

#[derive(Debug, PartialEq)]
pub struct Error {
    pub offset: usize,
    pub message: Option<&'static str>,
}

/// Decode a validated Tape string interior in place. Preserve individual UTF-16
/// units for JS. Scalar-only consumers validate pairs with String::from_utf16.
pub fn unescape_units(out: &mut Vec<u16>) -> Option<()> {
    let mut r = 0;
    let mut w = 0;
    while r < out.len() {
        let mut c = out[r];
        r += 1;
        if c == 92 {
            c = match *out.get(r)? {
                98 => 8,
                102 => 12,
                110 => 10,
                114 => 13,
                116 => 9,
                117 => {
                    let mut u = 0;
                    for _ in 0..4 {
                        r += 1;
                        u = u * 16 + char::from_u32((*out.get(r)?).into())?.to_digit(16)? as u16;
                    }
                    u
                }
                x => x,
            };
            r += 1;
        }
        out[w] = c;
        w += 1;
    }
    out.truncate(w);
    Some(())
}

// One bit per byte that can end a string run. In writer mode ED can
// introduce a lone surrogate. Structural mode also marks JSON punctuation.
#[cfg(target_arch = "x86_64")]
#[target_feature(enable = "avx2")]
unsafe fn mask<const WRITE: bool>(block: &[u8; 32]) -> u32 {
    use std::arch::x86_64::*;
    let x = _mm256_loadu_si256(block.as_ptr().cast());
    let eq = |b: u8| _mm256_cmpeq_epi8(x, _mm256_set1_epi8(b as i8));
    let or = |a, b| _mm256_or_si256(a, b);
    let ctrl = _mm256_cmpeq_epi8(_mm256_min_epu8(x, _mm256_set1_epi8(31)), x);
    let special = or(ctrl, or(eq(b'"'), eq(b'\\')));
    let y = _mm256_or_si256(x, _mm256_set1_epi8(32));
    let braces = or(
        _mm256_cmpeq_epi8(y, _mm256_set1_epi8(123)),
        _mm256_cmpeq_epi8(y, _mm256_set1_epi8(125)),
    );
    _mm256_movemask_epi8(or(
        special,
        if WRITE {
            eq(0xed)
        } else {
            or(braces, or(eq(b','), eq(b':')))
        },
    )) as u32
}

#[cfg(target_arch = "aarch64")]
#[target_feature(enable = "neon")]
unsafe fn mask<const WRITE: bool>(block: &[u8; 32]) -> u32 {
    use std::arch::aarch64::*;
    let half = |p| {
        let x = vld1q_u8(p);
        let eq = |b| vceqq_u8(x, vdupq_n_u8(b));
        let special = vorrq_u8(vcltq_u8(x, vdupq_n_u8(32)), vorrq_u8(eq(b'"'), eq(b'\\')));
        let y = vorrq_u8(x, vdupq_n_u8(32));
        let braces = vorrq_u8(vceqq_u8(y, vdupq_n_u8(123)), vceqq_u8(y, vdupq_n_u8(125)));
        let marks = vorrq_u8(
            special,
            if WRITE {
                eq(0xed)
            } else {
                vorrq_u8(braces, vorrq_u8(eq(b','), eq(b':')))
            },
        );
        let bits = vandq_u8(
            marks,
            vld1q_u8([1, 2, 4, 8, 16, 32, 64, 128, 1, 2, 4, 8, 16, 32, 64, 128].as_ptr()),
        );
        vaddv_u8(vget_low_u8(bits)) as u32 | (vaddv_u8(vget_high_u8(bits)) as u32) << 8
    };
    half(block.as_ptr()) | half(block.as_ptr().add(16)) << 16
}

fn classify<const WRITE: bool>(s: &[u8]) -> u32 {
    if let Some(block) = s.first_chunk::<32>() {
        // SAFETY: load stays within the array, and CPU support is checked.
        #[cfg(target_arch = "x86_64")]
        if std::is_x86_feature_detected!("avx2") {
            return unsafe { mask::<WRITE>(block) };
        }
        #[cfg(target_arch = "aarch64")]
        if std::arch::is_aarch64_feature_detected!("neon") {
            return unsafe { mask::<WRITE>(block) };
        }
    }
    s.iter().take(32).enumerate().fold(0, |m, (i, &b)| {
        let mark = b < 32
            || matches!(b, b'"' | b'\\')
            || if WRITE {
                b == 0xed
            } else {
                matches!(b, b'{' | b'}' | b'[' | b']' | b',' | b':')
            };
        m | (mark as u32) << i
    })
}

pub fn escape_run(s: &[u8]) -> usize {
    let mut i = 0;
    while i < s.len() {
        let m = classify::<true>(&s[i..]);
        if m != 0 {
            return i + m.trailing_zeros() as usize;
        }
        i += 32;
    }
    s.len()
}

struct Scanner<'a> {
    s: &'a [u8],
    p: usize,
    base: usize,
    marks: u32,
    words: Vec<[u8; 8]>,
}
type Result<T> = std::result::Result<T, Error>;
impl<'a> Tape<'a> {
    pub fn scan(src: &'a [u8]) -> Result<Self> {
        if src.len() > u32::MAX as usize {
            return Err(Error {
                offset: 0,
                message: Some("Input too long"),
            });
        }
        Scanner {
            s: src,
            p: 0,
            base: usize::MAX,
            marks: 0,
            words: Vec::new(),
        }
        .scan()
    }
    pub fn bytes(&self) -> &[u8] {
        self.words.as_flattened()
    }
    /// Reborrow the private index buffer produced by scan for this exact source.
    pub fn view(src: &'a [u8], bytes: &'a [u8]) -> Self {
        Self {
            src,
            words: std::borrow::Cow::Borrowed(bytes.as_chunks::<8>().0),
        }
    }
    pub fn len(&self) -> usize {
        self.words.len()
    }
    pub fn is_empty(&self) -> bool {
        self.words.is_empty()
    }
    pub fn kind(&self, i: usize) -> u8 {
        self.src[u64::from_ne_bytes(self.words[i]) as u32 as usize]
    }
    pub fn next(&self, i: usize) -> usize {
        if matches!(self.kind(i), b'[' | b'{') {
            (u64::from_ne_bytes(self.words[i]) >> 32) as usize
        } else {
            i + 1
        }
    }
    pub fn scalar(&self, i: usize) -> Option<&'a [u8]> {
        let w = u64::from_ne_bytes(*self.words.get(i)?);
        if matches!(self.kind(i), b'[' | b'{') {
            return None;
        }
        Some(&self.src[w as u32 as usize..(w >> 32) as usize])
    }
}
impl<'a> Scanner<'a> {
    fn error(&self, msg: &'static str) -> Error {
        Error {
            offset: self.p,
            message: Some(msg),
        }
    }
    fn unexpected(&self) -> Error {
        Error {
            offset: self.p,
            message: None,
        }
    }
    fn peek(&self) -> u8 {
        self.s.get(self.p).copied().unwrap_or(0)
    }
    fn eat(&mut self, b: u8) -> bool {
        if self.peek() != b {
            return false;
        }
        self.p += 1;
        true
    }
    fn ws(&mut self) {
        while matches!(self.peek(), b' ' | b'\r' | b'\n' | b'\t') {
            self.p += 1
        }
    }
    fn mark(&mut self) -> usize {
        while self.p < self.s.len() {
            if self.base != self.p / 32 * 32 {
                self.base = self.p / 32 * 32;
                self.marks = classify::<false>(&self.s[self.base..]);
            }
            let bits = self.marks & (u32::MAX << (self.p - self.base));
            if bits != 0 {
                return self.base + bits.trailing_zeros() as usize;
            }
            self.p = (self.base + 32).min(self.s.len());
        }
        self.p
    }
    fn string(&mut self) -> Result<()> {
        self.p += 1;
        loop {
            self.p = self.mark();
            if self.p == self.s.len() {
                return Err(self.error("Unterminated string"));
            }
            match self.peek() {
                b'"' => {
                    self.p += 1;
                    return Ok(());
                }
                b'\\' => {
                    self.p += 1;
                    match self.peek() {
                        b'u' => {
                            for _ in 0..4 {
                                self.p += 1;
                                if !self.peek().is_ascii_hexdigit() {
                                    return Err(self.error("Bad Unicode escape"));
                                }
                            }
                        }
                        b'"' | b'\\' | b'/' | b'b' | b'f' | b'n' | b'r' | b't' => {}
                        c if c >= 0xc4 || self.p == self.s.len() => return Err(self.unexpected()),
                        _ => return Err(self.error("Bad escaped character")),
                    }
                }
                0..=31 => return Err(self.error("Bad control character in string literal")),
                _ => {}
            }
            self.p += 1;
        }
    }
    fn digits(&mut self, msg: &'static str) -> Result<()> {
        if !self.peek().is_ascii_digit() {
            return Err(self.error(msg));
        }
        while self.peek().is_ascii_digit() {
            self.p += 1
        }
        Ok(())
    }
    fn number(&mut self) -> Result<()> {
        self.eat(b'-');
        if self.eat(b'0') {
            if self.peek().is_ascii_digit() {
                return Err(self.error("Unexpected number"));
            }
        } else {
            self.digits("No number after minus sign")?
        }
        if self.eat(b'.') {
            self.digits("Unterminated fractional number")?
        }
        if self.eat(b'e') || self.eat(b'E') {
            if !self.eat(b'+') {
                self.eat(b'-');
            }
            self.digits("Exponent part is missing a number")?;
        }
        Ok(())
    }
    fn key(&mut self, first: bool) -> Result<()> {
        if self.peek() != b'"' {
            return Err(self.error(if first {
                "Expected property name or '}'"
            } else {
                "Expected double-quoted property name"
            }));
        }
        let start = self.p;
        self.string()?;
        self.words
            .push((start as u64 | (self.p as u64) << 32).to_ne_bytes());
        self.ws();
        if !self.eat(b':') {
            return Err(self.error("Expected ':' after property name"));
        }
        Ok(())
    }
    fn scan(mut self) -> Result<Tape<'a>> {
        let mut stack = Vec::new();
        loop {
            self.ws();
            let start = self.p;
            match self.peek() {
                b'[' | b'{' => {
                    let object = self.peek() == b'{';
                    self.p += 1;
                    self.ws();
                    if !self.eat(if object { b'}' } else { b']' }) {
                        stack.push((self.words.len(), object));
                        self.words.push((start as u64).to_ne_bytes());
                        if object {
                            self.key(true)?
                        }
                        continue;
                    }
                    self.words
                        .push((start as u64 | ((self.words.len() + 1) as u64) << 32).to_ne_bytes());
                }
                c => {
                    match c {
                        b'"' => self.string()?,
                        b'-' | b'0'..=b'9' => self.number()?,
                        b't' | b'n' | b'f' => {
                            let word: &[u8] = match c {
                                b't' => b"true",
                                b'n' => b"null",
                                _ => b"false",
                            };
                            for &b in word {
                                if !self.eat(b) {
                                    return Err(self.unexpected());
                                }
                            }
                        }
                        _ => return Err(self.unexpected()),
                    }
                    self.words
                        .push((start as u64 | (self.p as u64) << 32).to_ne_bytes());
                }
            }
            loop {
                self.ws();
                let Some(&(open, obj)) = stack.last() else {
                    if self.p != self.s.len() {
                        return Err(self.error("Unexpected non-whitespace character after JSON"));
                    }
                    return Ok(Tape {
                        src: self.s,
                        words: self.words.into(),
                    });
                };
                if self.eat(b',') {
                    self.ws();
                    if obj {
                        self.key(false)?
                    }
                    break;
                }
                if !self.eat(if obj { b'}' } else { b']' }) {
                    return Err(self.error(if obj {
                        "Expected ',' or '}' after property value"
                    } else {
                        "Expected ',' or ']' after array element"
                    }));
                }
                stack.pop();
                let end = self.words.len();
                self.words[open] =
                    (u64::from_ne_bytes(self.words[open]) | (end as u64) << 32).to_ne_bytes();
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn all_lanes() {
        for i in 0..64 {
            for b in 0..=255u8 {
                let mut s = [b'a'; 96];
                s[i] = b;
                let expected = if matches!(b, 0..=31 | 34 | 92 | 237) {
                    i
                } else {
                    96
                };
                assert_eq!(escape_run(&s), expected);
                let mark = matches!(b, 0..=31 | 34 | 92 | 44 | 58 | 91 | 93 | 123 | 125);
                assert_eq!(
                    classify::<false>(&s[i / 32 * 32..]),
                    (mark as u32) << (i % 32)
                );
            }
        }
    }
    #[test]
    fn nested() {
        let s = br#"[{"a":[{},1,"}[]\""]},false]"#;
        let t = Tape::scan(s).unwrap();
        assert_eq!(t.next(1), 7);
        assert_eq!(t.scalar(7), Some(b"false".as_slice()));
        let deep = format!("{}0{}", "[".repeat(100000), "]".repeat(100000));
        assert_eq!(Tape::scan(deep.as_bytes()).unwrap().next(0), 100001);
        assert!(Tape::scan(&deep.as_bytes()[1..]).is_err());
    }
}
