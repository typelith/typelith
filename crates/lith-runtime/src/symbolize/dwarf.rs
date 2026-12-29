//! A small DWARF 4 / 5 reader for the stack trace path: the line-number program (address → file:line:column) and the
//! `DW_TAG_subprogram` names (address → function). It reads only what the compiler's line-tables-only metadata
//! (packages/compiler/src/emit/debug/m5-debug.ts) and rustc's tables contain; anything else makes the parse return `None`.
use std::string::{String, ToString};
use std::vec::Vec;

pub struct Sections<'a> {
    pub line: &'a [u8],
    pub info: &'a [u8],
    pub abbrev: &'a [u8],
    pub str_: &'a [u8],
    pub line_str: &'a [u8],
    pub str_offsets: &'a [u8],
    pub addr: &'a [u8],
}

struct Reader<'a> {
    data: &'a [u8],
    pos: usize,
}

impl<'a> Reader<'a> {
    fn new(data: &'a [u8], pos: usize) -> Self {
        Reader { data, pos }
    }
    fn bytes(&mut self, n: usize) -> Option<&'a [u8]> {
        let b = self.data.get(self.pos..self.pos.checked_add(n)?)?;
        self.pos += n;
        Some(b)
    }
    fn u8(&mut self) -> Option<u8> {
        Some(self.bytes(1)?[0])
    }
    fn u16(&mut self) -> Option<u16> {
        Some(u16::from_le_bytes(self.bytes(2)?.try_into().ok()?))
    }
    fn u32(&mut self) -> Option<u32> {
        Some(u32::from_le_bytes(self.bytes(4)?.try_into().ok()?))
    }
    fn u64(&mut self) -> Option<u64> {
        Some(u64::from_le_bytes(self.bytes(8)?.try_into().ok()?))
    }
    fn uint(&mut self, n: usize) -> Option<u64> {
        if n == 0 || n > 8 {
            return None;
        }
        let b = self.bytes(n)?;
        Some(b.iter().rev().fold(0u64, |a, &x| (a << 8) | x as u64))
    }
    fn uleb(&mut self) -> Option<u64> {
        let mut rest = self.data.get(self.pos..)?;
        let value = leb128::read::unsigned(&mut rest).ok()?;
        self.pos = self.data.len() - rest.len();
        Some(value)
    }
    fn sleb(&mut self) -> Option<i64> {
        let mut rest = self.data.get(self.pos..)?;
        let value = leb128::read::signed(&mut rest).ok()?;
        self.pos = self.data.len() - rest.len();
        Some(value)
    }
    fn cstr(&mut self) -> Option<&'a [u8]> {
        let rest = self.data.get(self.pos..)?;
        let end = rest.iter().position(|&c| c == 0)?;
        self.pos += end + 1;
        Some(&rest[..end])
    }
    fn at_end(&self) -> bool {
        self.pos >= self.data.len()
    }
}

fn cstr_at(section: &[u8], offset: u64) -> Option<String> {
    let off = usize::try_from(offset).ok()?;
    let rest = section.get(off..)?;
    let end = rest.iter().position(|&c| c == 0)?;
    Some(String::from_utf8_lossy(&rest[..end]).into_owned())
}

/// An attribute value as far as this reader cares: strings, numbers, and "something skipped".
enum Value {
    Str(String),
    Num(u64),
    /// An index into `.debug_str_offsets` (`StrX`) or `.debug_addr` (`AddrX`), resolved against the unit's bases.
    StrX(u64),
    AddrX(u64),
    Other,
}

const DW_FORM_ADDR: u64 = 0x01;
const DW_FORM_IMPLICIT_CONST: u64 = 0x21;

/// Read one attribute value of `form` (32-bit DWARF only).
fn read_form(r: &mut Reader, form: u64, addr_size: usize, s: &Sections) -> Option<Value> {
    Some(match form {
        DW_FORM_ADDR => Value::Num(r.uint(addr_size)?),
        0x03 => {
            let n = r.u16()? as usize;
            r.bytes(n)?;
            Value::Other
        }
        0x04 => {
            let n = r.u32()? as usize;
            r.bytes(n)?;
            Value::Other
        }
        0x05 => Value::Num(r.u16()? as u64),
        0x06 => Value::Num(r.u32()? as u64),
        0x07 => Value::Num(r.u64()?),
        0x08 => Value::Str(String::from_utf8_lossy(r.cstr()?).into_owned()),
        0x09 | 0x18 => {
            let n = r.uleb()? as usize;
            r.bytes(n)?;
            Value::Other
        }
        0x0a => {
            let n = r.u8()? as usize;
            r.bytes(n)?;
            Value::Other
        }
        0x0b => Value::Num(r.u8()? as u64),
        0x0c => Value::Num(r.u8()? as u64),
        0x0d => Value::Num(r.sleb()? as u64),
        0x0e => Value::Str(cstr_at(s.str_, r.u32()? as u64)?),
        0x0f => Value::Num(r.uleb()?),
        0x10 | 0x17 | 0x1c | 0x1d => Value::Num(r.u32()? as u64),
        0x11 => Value::Num(r.u8()? as u64),
        0x12 => Value::Num(r.u16()? as u64),
        0x13 => Value::Num(r.u32()? as u64),
        0x14 | 0x20 | 0x24 => Value::Num(r.u64()?),
        0x15 | 0x22 | 0x23 => Value::Num(r.uleb()?),
        0x1a => Value::StrX(r.uleb()?),
        0x1b => Value::AddrX(r.uleb()?),
        0x19 | DW_FORM_IMPLICIT_CONST => Value::Other,
        0x1e => {
            r.bytes(16)?;
            Value::Other
        }
        0x1f => Value::Str(cstr_at(s.line_str, r.u32()? as u64)?),
        0x25 => Value::StrX(r.u8()? as u64),
        0x26 => Value::StrX(r.u16()? as u64),
        0x27 => Value::StrX(r.uint(3)?),
        0x28 => Value::StrX(r.u32()? as u64),
        0x29 => Value::AddrX(r.u8()? as u64),
        0x2a => Value::AddrX(r.u16()? as u64),
        0x2b => Value::AddrX(r.uint(3)?),
        0x2c => Value::AddrX(r.u32()? as u64),
        _ => return None,
    })
}

#[derive(Clone, Copy)]
pub struct LineRow {
    pub addr: u64,
    pub file: u32,
    pub line: u32,
    pub col: u32,
    pub end: bool,
}

pub struct LineTable {
    rows: Vec<LineRow>,
    files: Vec<String>,
}

pub struct Location<'a> {
    pub file: &'a str,
    pub line: u32,
    pub col: u32,
}

impl LineTable {
    /// The row covering `addr` (the last row at or below it, unless a sequence ended in between).
    pub fn lookup(&self, addr: u64) -> Option<Location<'_>> {
        let i = self.rows.partition_point(|r| r.addr <= addr).checked_sub(1)?;
        let row = &self.rows[i];
        if row.end {
            return None;
        }
        Some(Location { file: self.files.get(row.file as usize)?, line: row.line, col: row.col })
    }
}

/// Parse every unit of `.debug_line`.
pub fn parse_lines(s: &Sections) -> Option<LineTable> {
    let mut r = Reader::new(s.line, 0);
    let mut rows: Vec<LineRow> = Vec::new();
    let mut files: Vec<String> = Vec::new();
    while !r.at_end() {
        let length = r.u32()? as usize;
        if length == 0xffff_ffff {
            return None; // 64-bit DWARF
        }
        let end = r.pos.checked_add(length)?;
        if end > s.line.len() {
            return None;
        }
        let version = r.u16()?;
        if !(4..=5).contains(&version) {
            return None;
        }
        if version >= 5 {
            r.bytes(2)?; // address size, segment selector size
        }
        let header_length = r.u32()? as usize;
        let program = r.pos.checked_add(header_length)?;
        if program > end {
            return None;
        }
        let min_inst = r.u8()? as u64;
        r.u8()?; // maximum operations per instruction
        r.u8()?; // default is_stmt
        let line_base = r.u8()? as i8 as i64;
        let line_range = r.u8()? as u64;
        let opcode_base = r.u8()?;
        let lengths = r.bytes(opcode_base.saturating_sub(1) as usize)?.to_vec();
        let base = u32::try_from(files.len()).ok()?;
        let dirs = read_entries(&mut r, version, s, true)?;
        let names = read_entries(&mut r, version, s, false)?;
        if r.pos > program {
            return None;
        }
        for (name, dir) in names {
            // directory 0 is the compile directory (relative names print as they are)
            files.push(if dir == 0 {
                name
            } else {
                let d = usize::try_from(dir).ok().and_then(|i| dirs.get(i)).map_or("", |d| d.0.as_str());
                std::format!("{d}/{name}")
            });
        }
        r.pos = program;
        let mut st = State::new(base);
        while r.pos < end {
            let op = r.u8()?;
            if op >= opcode_base {
                let adj = (op - opcode_base) as u64;
                let step = (adj / line_range.max(1)).checked_mul(min_inst)?;
                st.addr = st.addr.checked_add(step)?;
                st.line = st.line.saturating_add(line_base.saturating_add((adj % line_range.max(1)) as i64));
                st.emit(&mut rows, false);
            } else if op == 0 {
                let len = usize::try_from(r.uleb()?).ok()?;
                let at = r.pos;
                let next_pos = at.checked_add(len)?;
                if next_pos > end {
                    return None;
                }
                if len > 0 {
                    match r.u8()? {
                        1 => {
                            st.emit(&mut rows, true);
                            st = State::new(base);
                        }
                        2 => st.addr = r.uint(len.checked_sub(1)?)?,
                        _ => {}
                    }
                }
                r.pos = next_pos;
            } else {
                match op {
                    1 => st.emit(&mut rows, false),
                    2 => st.addr = st.addr.checked_add(r.uleb()?.checked_mul(min_inst)?)?,
                    3 => st.line = st.line.saturating_add(r.sleb()?),
                    4 => st.file = base.checked_add(u32::try_from(r.uleb()?).ok()?)?,
                    5 => st.col = u32::try_from(r.uleb()?).ok()?,
                    8 => {
                        let step = ((255 - opcode_base) as u64 / line_range.max(1)).checked_mul(min_inst)?;
                        st.addr = st.addr.checked_add(step)?;
                    }
                    9 => st.addr = st.addr.checked_add(r.u16()? as u64)?,
                    _ => {
                        let argc = *lengths.get((op - 1) as usize)?;
                        for _ in 0..argc {
                            r.uleb()?;
                        }
                    }
                }
            }
        }
        r.pos = end;
    }
    // at one address an ending sequence sorts before the one that starts there
    rows.sort_by_key(|r| (r.addr, !r.end as u8));
    Some(LineTable { rows, files })
}

struct State {
    addr: u64,
    file: u32,
    line: i64,
    col: u32,
}

impl State {
    fn new(base: u32) -> State {
        State { addr: 0, file: base + 1, line: 1, col: 0 }
    }
    fn emit(&self, rows: &mut Vec<LineRow>, end: bool) {
        rows.push(LineRow { addr: self.addr, file: self.file, line: self.line.max(0) as u32, col: self.col, end });
    }
}

/// The directory table (`dirs`: each `(path, 0)`) or the file table (each `(path, directory index)`) of a line header.
/// DWARF 4 tables are 1-based, so a placeholder takes index 0; DWARF 5 tables are 0-based already.
fn read_entries(r: &mut Reader, version: u16, s: &Sections, dirs: bool) -> Option<Vec<(String, u64)>> {
    let mut out: Vec<(String, u64)> = Vec::new();
    if version < 5 {
        out.push((String::new(), 0));
        loop {
            let name = r.cstr()?;
            if name.is_empty() {
                return Some(out);
            }
            let name = String::from_utf8_lossy(name).into_owned();
            if dirs {
                out.push((name, 0));
            } else {
                let dir = r.uleb()?;
                r.uleb()?;
                r.uleb()?;
                out.push((name, dir));
            }
        }
    }
    let count = r.u8()? as usize;
    let mut format = Vec::new();
    for _ in 0..count {
        format.push((r.uleb()?, r.uleb()?));
    }
    let n = r.uleb()?;
    if format.is_empty() && n > 0 {
        return None;
    }
    for _ in 0..n {
        if r.at_end() {
            return None;
        }
        let (mut path, mut dir) = (String::new(), 0u64);
        for &(content, form) in &format {
            match (content, read_form(r, form, 8, s)?) {
                (1, Value::Str(p)) => path = p,
                (2, Value::Num(d)) => dir = d,
                _ => {}
            }
        }
        out.push((path, dir));
    }
    Some(out)
}

pub struct Function {
    pub low: u64,
    pub high: u64,
    pub name: String,
}

struct Abbrev {
    tag: u64,
    attrs: Vec<(u64, u64, i64)>,
}

fn parse_abbrevs(data: &[u8], offset: usize) -> Option<Vec<(u64, Abbrev)>> {
    let mut r = Reader::new(data, offset);
    let mut out = Vec::new();
    loop {
        let code = r.uleb()?;
        if code == 0 {
            out.sort_by_key(|(c, _)| *c);
            return Some(out);
        }
        let tag = r.uleb()?;
        r.u8()?; // has-children flag: a subprogram's nested DIEs are skipped like any other
        let mut attrs = Vec::new();
        loop {
            let (at, form) = (r.uleb()?, r.uleb()?);
            if at == 0 && form == 0 {
                break;
            }
            let implicit = if form == DW_FORM_IMPLICIT_CONST { r.sleb()? } else { 0 };
            attrs.push((at, form, implicit));
        }
        out.push((code, Abbrev { tag, attrs }));
    }
}


const DW_TAG_SUBPROGRAM: u64 = 0x2e;
const DW_TAG_COMPILE_UNIT: u64 = 0x11;
const DW_AT_STR_OFFSETS_BASE: u64 = 0x72;
const DW_AT_ADDR_BASE: u64 = 0x73;
const DW_AT_NAME: u64 = 0x03;
const DW_AT_LOW_PC: u64 = 0x11;
const DW_AT_HIGH_PC: u64 = 0x12;

/// Every subprogram with a name and an address range, sorted by address. Ranges at address 0 belong to functions the
/// linker dropped; they are left out.
pub fn parse_functions(s: &Sections) -> Option<Vec<Function>> {
    let mut r = Reader::new(s.info, 0);
    let mut out: Vec<Function> = Vec::new();
    while !r.at_end() {
        let length = r.u32()? as usize;
        if length == 0xffff_ffff {
            return None;
        }
        let end = r.pos.checked_add(length)?;
        if end > s.info.len() {
            return None;
        }
        let version = r.u16()?;
        let (abbrev_offset, addr_size) = if version >= 5 {
            let unit_type = r.u8()?;
            let addr_size = r.u8()? as usize;
            let off = r.u32()? as usize;
            if unit_type != 1 {
                r.pos = end;
                continue;
            }
            (off, addr_size)
        } else if version >= 2 {
            let off = r.u32()? as usize;
            (off, r.u8()? as usize)
        } else {
            return None;
        };
        if addr_size == 0 || addr_size > 8 {
            return None;
        }
        let abbrevs = parse_abbrevs(s.abbrev, abbrev_offset)?;
        // the unit's bases default to the end of the table headers (8 bytes) until its first DIE says otherwise
        let (mut str_base, mut addr_base) = (8u64, 8u64);
        while r.pos < end {
            let code = r.uleb()?;
            if code == 0 {
                continue;
            }
            let ab = &abbrevs[abbrevs.binary_search_by_key(&code, |(c, _)| *c).ok()?].1;
            let (mut name, mut low, mut high, mut high_is_addr) = (None, None, None, false);
            for &(at, form, implicit) in &ab.attrs {
                let v = if form == DW_FORM_IMPLICIT_CONST { Value::Num(implicit as u64) } else { read_form(&mut r, form, addr_size, s)? };
                if ab.tag == DW_TAG_COMPILE_UNIT {
                    match (at, v) {
                        (DW_AT_STR_OFFSETS_BASE, Value::Num(b)) => str_base = b,
                        (DW_AT_ADDR_BASE, Value::Num(b)) => addr_base = b,
                        _ => {}
                    }
                    continue;
                }
                if ab.tag != DW_TAG_SUBPROGRAM {
                    continue;
                }
                let v = match v {
                    Value::StrX(i) => {
                        let off = i
                            .checked_mul(4)
                            .and_then(|d| str_base.checked_add(d))
                            .and_then(|at| usize::try_from(at).ok())
                            .and_then(|at| s.str_offsets.get(at..at.checked_add(4)?))
                            .map(|b| u32::from_le_bytes(b.try_into().unwrap_or([0; 4])));
                        match off.and_then(|o| cstr_at(s.str_, o as u64)) {
                            Some(n) => Value::Str(n),
                            None => Value::Other,
                        }
                    }
                    Value::AddrX(i) => {
                        let entry = i
                            .checked_mul(addr_size as u64)
                            .and_then(|d| addr_base.checked_add(d))
                            .and_then(|at| usize::try_from(at).ok())
                            .and_then(|at| s.addr.get(at..at.checked_add(8)?));
                        match entry {
                            Some(b) if addr_size == 8 => Value::Num(u64::from_le_bytes(b.try_into().unwrap_or([0; 8]))),
                            _ => Value::Other,
                        }
                    }
                    other => other,
                };
                match (at, v) {
                    (DW_AT_NAME, Value::Str(n)) => name = Some(n),
                    (DW_AT_LOW_PC, Value::Num(a)) => low = Some(a),
                    (DW_AT_HIGH_PC, Value::Num(a)) => {
                        high = Some(a);
                        high_is_addr = form == DW_FORM_ADDR;
                    }
                    _ => {}
                }
            }
            if let (Some(name), Some(low), Some(high)) = (name, low, high) {
                if low != 0 {
                    if let Some(end_pc) = if high_is_addr { Some(high) } else { low.checked_add(high) } {
                        out.push(Function { low, high: end_pc, name: name.to_string() });
                    }
                }
            }
        }
        r.pos = end;
    }
    out.sort_by_key(|f| f.low);
    Some(out)
}

/// The function whose range contains `addr`.
pub fn function_at(functions: &[Function], addr: u64) -> Option<&str> {
    let i = functions.partition_point(|f| f.low <= addr).checked_sub(1)?;
    let f = &functions[i];
    (addr < f.high).then_some(f.name.as_str())
}
