use super::*;
use std::vec;

fn uleb(mut v: u64) -> Vec<u8> {
    let mut out = Vec::new();
    loop {
        let b = (v & 0x7f) as u8;
        v >>= 7;
        if v == 0 {
            out.push(b);
            return out;
        }
        out.push(b | 0x80);
    }
}

/// `.debug_line` of one unit with one file `main.ts` (dir 0) and rows: 0x1000 line 3 col 5, 0x1010 line 7 col 9, end at 0x1020.
fn line_section(version: u16) -> Vec<u8> {
    let mut header = vec![1u8, 1, 1, 0xfb, 14, 13]; // min_inst, max_ops, default_is_stmt, line_base -5, line_range 14, opcode_base 13
    header.extend([0u8, 1, 1, 1, 1, 0, 0, 0, 1, 0, 0, 1]); // standard_opcode_lengths
    if version >= 5 {
        header.extend([1u8, 1, 0x08]); // directory format: path as inline string
        header.extend(uleb(1));
        header.extend(b".\0");
        header.extend([2u8, 1, 0x08, 2, 0x0b]); // file format: path string, directory index data1
        header.extend(uleb(1));
        header.extend(b"main.ts\0");
        header.push(0);
    } else {
        header.push(0); // no include directories
        header.extend(b"main.ts\0");
        header.extend([0u8, 0, 0]);
        header.push(0);
    }
    let mut program = vec![0u8, 9, 2];
    program.extend(0x1000u64.to_le_bytes());
    program.extend([4u8]); // set_file
    program.extend(uleb(if version >= 5 { 0 } else { 1 }));
    program.extend([5u8, 5]); // column 5
    program.extend([3u8, 2]); // advance_line +2 -> 3
    program.push(1); // copy
    program.extend([2u8, 0x10]); // advance_pc 16
    program.extend([5u8, 9]); // column 9
    program.extend([3u8, 4]); // line 7
    program.push(1);
    program.extend([2u8, 0x10]);
    program.extend([0u8, 1, 1]); // end_sequence at 0x1020
    let mut unit = Vec::new();
    unit.extend(version.to_le_bytes());
    if version >= 5 {
        unit.extend([8u8, 0]);
    }
    unit.extend((header.len() as u32).to_le_bytes());
    unit.extend(header);
    unit.extend(program);
    let mut out = (unit.len() as u32).to_le_bytes().to_vec();
    out.extend(unit);
    out
}

/// `.debug_abbrev` / `.debug_info`: a compile unit with one `DW_TAG_subprogram` named "run" over [0x1000, 0x1020).
fn info_sections() -> (Vec<u8>, Vec<u8>) {
    let mut abbrev = vec![1u8, 0x11, 1, 0, 0]; // CU, has children, no attributes
    abbrev.extend([2u8, 0x2e, 0, 0x03, 0x08, 0x11, 0x01, 0x12, 0x06, 0, 0, 0]); // subprogram: name string, low_pc addr, high_pc data4
    let mut body = Vec::new();
    body.extend(5u16.to_le_bytes());
    body.extend([1u8, 8]); // DW_UT_compile, address size
    body.extend(0u32.to_le_bytes()); // abbrev offset
    body.push(1);
    body.push(2);
    body.extend(b"run\0");
    body.extend(0x1000u64.to_le_bytes());
    body.extend(0x20u32.to_le_bytes());
    body.push(0);
    let mut info = (body.len() as u32).to_le_bytes().to_vec();
    info.extend(body);
    (abbrev, info)
}

/// A minimal ELF64 image holding the given named sections (no program headers).
fn elf_image(kind: u16, sections: &[(&str, Vec<u8>)]) -> Vec<u8> {
    let mut names = vec![0u8];
    let mut name_at = Vec::new();
    for (n, _) in sections {
        name_at.push(names.len() as u32);
        names.extend(n.as_bytes());
        names.push(0);
    }
    let shstr_name = names.len() as u32;
    names.extend(b".shstrtab\0");
    let mut image = vec![0u8; 64];
    let mut headers: Vec<(u32, usize, usize)> = Vec::new();
    for (i, (_, data)) in sections.iter().enumerate() {
        headers.push((name_at[i], image.len(), data.len()));
        image.extend(data);
    }
    headers.push((shstr_name, image.len(), names.len()));
    image.extend(&names);
    let shoff = image.len();
    image.extend([0u8; 64]); // null section header
    for (name, off, size) in &headers {
        let mut h = [0u8; 64];
        h[0..4].copy_from_slice(&name.to_le_bytes());
        h[4..8].copy_from_slice(&1u32.to_le_bytes());
        h[0x18..0x20].copy_from_slice(&(*off as u64).to_le_bytes());
        h[0x20..0x28].copy_from_slice(&(*size as u64).to_le_bytes());
        image.extend(h);
    }
    image[0..4].copy_from_slice(b"\x7fELF");
    image[4] = 2;
    image[5] = 1;
    image[16..18].copy_from_slice(&kind.to_le_bytes());
    image[0x28..0x30].copy_from_slice(&(shoff as u64).to_le_bytes());
    image[0x3a..0x3c].copy_from_slice(&64u16.to_le_bytes());
    image[0x3c..0x3e].copy_from_slice(&((headers.len() + 1) as u16).to_le_bytes());
    image[0x3e..0x40].copy_from_slice(&(headers.len() as u16).to_le_bytes()); // shstrtab is the last header
    image
}

fn frame(line: u32, column: u32) -> Frame {
    Frame { function: "run".into(), file: "main.ts".into(), line, column, makes_error: false, library: false, awaiting: false }
}

#[test]
fn return_addresses_map_to_their_call_line_in_dwarf_4_and_5() {
    for version in [4u16, 5] {
        let (abbrev, info) = info_sections();
        let image = elf_image(2, &[(".debug_line", line_section(version)), (".debug_abbrev", abbrev), (".debug_info", info)]);
        // a return address one past the call: 0x1005 is inside the first row, 0x1011 inside the second
        assert_eq!(symbolize_in(&image, 0, &[0x1005, 0x1011]), vec![frame(3, 5), frame(7, 9)], "version {version}");
        // the end of the sequence and addresses below it have no line
        assert_eq!(symbolize_in(&image, 0, &[0x1021, 0x1000, 0x10]), vec![], "version {version}");
    }
}

/// `run` at 0x1000 with a call of `middle` at line 20 inlined, and in that one a call of `Fault`, which makes an error, at line 30.
fn inlined_info() -> (Vec<u8>, Vec<u8>) {
    let mut abbrev = vec![1u8, 0x11, 1, 0x10, 0x17, 0, 0]; // CU: stmt_list
    abbrev.extend([2u8, 0x2e, 0, 0x03, 0x08, 0, 0]); // abstract function: name
    abbrev.extend([3u8, 0x2e, 0, 0x03, 0x08, 0x34, 0x19, 0, 0]); // the same, artificial
    abbrev.extend([4u8, 0x2e, 1, 0x31, 0x13, 0x11, 0x01, 0x12, 0x06, 0, 0]); // instance: abstract_origin, low_pc, high_pc
    // inlined: abstract_origin, low_pc, high_pc, call_file, call_line, call_column
    abbrev.extend([5u8, 0x1d, 1, 0x31, 0x13, 0x11, 0x01, 0x12, 0x06, 0x58, 0x0b, 0x59, 0x0b, 0x57, 0x0b, 0, 0]);
    abbrev.extend([6u8, 0x1d, 0, 0x31, 0x13, 0x55, 0x17, 0x58, 0x0b, 0x59, 0x0b, 0x57, 0x0b, 0, 0, 0]); // the same with ranges
    let mut body = Vec::new();
    body.extend(4u16.to_le_bytes());
    body.extend(0u32.to_le_bytes()); // abbrev offset
    body.push(8);
    body.push(1);
    body.extend(0u32.to_le_bytes());
    let mut names = Vec::new();
    for (abbreviation, name) in [(2u8, &b"run\0"[..]), (2, b"middle\0"), (3, b"Fault\0")] {
        names.push(body.len() as u32 + 4); // counted from the length field
        body.push(abbreviation);
        body.extend(name);
    }
    body.push(4);
    body.extend(names[0].to_le_bytes());
    body.extend(0x1000u64.to_le_bytes());
    body.extend(0x20u32.to_le_bytes());
    body.push(5);
    body.extend(names[1].to_le_bytes());
    body.extend(0x1000u64.to_le_bytes());
    body.extend(0x10u32.to_le_bytes());
    body.extend([1u8, 20, 2]);
    body.push(6);
    body.extend(names[2].to_le_bytes());
    body.extend(0u32.to_le_bytes());
    body.extend([1u8, 30, 3]);
    body.extend([0u8, 0, 0]);
    let mut info = (body.len() as u32).to_le_bytes().to_vec();
    info.extend(body);
    (abbrev, info)
}

#[test]
fn an_inlined_call_has_a_frame_and_the_place_of_the_call() {
    let (abbrev, info) = inlined_info();
    let ranges = [0x1000u64, 0x1008, 0, 0].iter().flat_map(|a| a.to_le_bytes()).collect();
    let image = elf_image(2, &[(".debug_line", line_section(4)), (".debug_abbrev", abbrev), (".debug_info", info), (".debug_ranges", ranges)]);
    let at = |function: &str, line, column, makes_error| Frame { function: function.into(), makes_error, ..frame(line, column) };
    assert_eq!(symbolize_in(&image, 0, &[0x1005, 0x100c, 0x1011]), vec![
        at("Fault", 3, 5, true), at("middle", 30, 3, false), at("run", 20, 2, false),
        at("middle", 3, 5, false), at("run", 20, 2, false),
        at("run", 7, 9, false),
    ]);
    // DWARF 5 keeps the ranges in lists of another form
    let mut lists = vec![4u8]; // offset pair
    lists.extend(uleb(0x1000));
    lists.extend(uleb(0x1008));
    lists.push(0);
    let s = dwarf::Sections { line: &[], info: &[], abbrev: &[], str_: &[], line_str: &[], str_offsets: &[], addr: &[], ranges: &[], rnglists: &lists };
    assert_eq!([0x1005, 0x1008].map(|a| dwarf::in_list(&s, 0, 8, 0, 8, a)), [Some(true), Some(false)]);
}

#[test]
fn a_moved_image_subtracts_the_load_bias() {
    let (abbrev, info) = info_sections();
    let image = elf_image(3, &[(".debug_line", line_section(5)), (".debug_abbrev", abbrev), (".debug_info", info)]);
    assert_eq!(symbolize_in(&image, 0x5555_0000, &[0x5555_1005]), vec![frame(3, 5)]);
}

#[test]
fn no_debug_information_yields_no_frames() {
    assert_eq!(symbolize_in(b"not an elf", 0, &[0x1005]), vec![]);
    assert_eq!(symbolize_in(&elf_image(2, &[(".text", vec![0x90])]), 0, &[0x1005]), vec![]);
    assert_eq!(format(&[]), "");
    assert_eq!(format(&[frame(3, 5)]), "    at run (main.ts:3:5)\n");
}

/// A minimal thin Mach-O (64-bit, little endian): an optional `LC_UUID` and one `LC_SEGMENT_64` named `segment` with the
/// given sections (Mach-O names), contents after the load commands.
fn macho_image(uuid: Option<[u8; 16]>, segment: &str, sections: &[(&str, Vec<u8>)]) -> Vec<u8> {
    let name16 = |s: &str| {
        let mut b = [0u8; 16];
        b[..s.len()].copy_from_slice(s.as_bytes());
        b
    };
    let seg_size = 72 + 80 * sections.len();
    let uuid_size = if uuid.is_some() { 24 } else { 0 };
    let mut data_at = 32 + uuid_size + seg_size;
    let mut commands = Vec::new();
    if let Some(u) = uuid {
        commands.extend(0x1bu32.to_le_bytes());
        commands.extend(24u32.to_le_bytes());
        commands.extend(u);
    }
    commands.extend(0x19u32.to_le_bytes());
    commands.extend((seg_size as u32).to_le_bytes());
    commands.extend(name16(segment));
    commands.extend([0u8; 40]); // vmaddr, vmsize, fileoff, filesize, maxprot, initprot
    commands.extend((sections.len() as u32).to_le_bytes());
    commands.extend(0u32.to_le_bytes()); // flags
    let mut data: Vec<u8> = Vec::new();
    for (name, bytes) in sections {
        commands.extend(name16(name));
        commands.extend(name16(segment));
        commands.extend(0u64.to_le_bytes()); // addr
        commands.extend((bytes.len() as u64).to_le_bytes());
        commands.extend((data_at as u32).to_le_bytes());
        commands.extend([0u8; 12]); // align, reloff, nreloc
        commands.extend(0u32.to_le_bytes()); // flags: S_REGULAR
        commands.extend([0u8; 12]); // reserved1..3
        data.extend(bytes);
        data_at += bytes.len();
    }
    let mut image = Vec::new();
    image.extend(0xfeed_facfu32.to_le_bytes());
    image.extend(0x0100_000cu32.to_le_bytes()); // CPU_TYPE_ARM64
    image.extend(0u32.to_le_bytes());
    image.extend(0xau32.to_le_bytes()); // MH_DSYM
    image.extend((1 + uuid.is_some() as u32).to_le_bytes());
    image.extend((commands.len() as u32).to_le_bytes());
    image.extend([0u8; 8]); // flags, reserved
    image.extend(commands);
    image.extend(data);
    image
}

fn dsym(uuid: Option<[u8; 16]>) -> Vec<u8> {
    let (abbrev, info) = info_sections();
    macho_image(uuid, "__DWARF", &[("__debug_line", line_section(5)), ("__debug_abbrev", abbrev), ("__debug_info", info)])
}

#[test]
fn mach_o_dwarf_segment_maps_return_addresses_after_the_slide() {
    // DWARF addresses are link-time addresses: a return address in the running image is the slide above them
    assert_eq!(symbolize_in(&dsym(None), 0, &[0x1005, 0x1011]), vec![frame(3, 5), frame(7, 9)]);
    assert_eq!(symbolize_in(&dsym(None), 0x4000, &[0x5005]), vec![frame(3, 5)]);
    assert_eq!(symbolize_in(&dsym(None), 0x4000, &[0x1005]), vec![]);
}

#[test]
fn mach_o_section_names_are_cut_to_sixteen_bytes() {
    let image = macho_image(None, "__DWARF", &[("__debug_str_offs", vec![1, 2]), ("__debug_line_str", vec![3])]);
    let m = macho::MachO::parse(&image).expect("parse");
    assert_eq!(m.dwarf(".debug_str_offsets"), [1, 2]);
    assert_eq!(m.dwarf(".debug_line_str"), [3]);
    assert_eq!(m.dwarf(".debug_addr"), [] as [u8; 0]);
    // the same names outside the __DWARF segment are not debug information
    let text = macho_image(None, "__TEXT", &[("__debug_line", line_section(5))]);
    assert_eq!(macho::MachO::parse(&text).expect("parse").dwarf(".debug_line"), [] as [u8; 0]);
    assert_eq!(symbolize_in(&text, 0, &[0x1005]), vec![]);
}

#[test]
fn mach_o_dsym_belongs_to_the_executable_with_its_uuid() {
    let exe = macho_image(Some([7; 16]), "__TEXT", &[]);
    assert_eq!(macho::uuid(&exe), Some([7; 16]));
    assert!(same_uuid(&exe, &dsym(Some([7; 16]))));
    assert!(!same_uuid(&exe, &dsym(Some([8; 16]))), "a stale dSYM");
    assert!(!same_uuid(&exe, &dsym(None)));
    assert!(!same_uuid(&macho_image(None, "__TEXT", &[]), &dsym(None)), "no UUID proves nothing");
    // the loader has the header and the load commands only
    let whole = dsym(Some([7; 16]));
    let commands = u32::from_le_bytes(whole[20..24].try_into().expect("sizeofcmds")) as usize;
    assert!(same_uuid(&whole[..32 + commands], &whole));
}

/// What LLVM's dsymutil 23.1.5 makes of a program for macOS 14.0 with one function in main.ts and 64 KiB of code without
/// lines: 8.6 kB, in which `__TEXT,__text` has the offset 0 and a size of 65572 bytes.
const DSYM: &[u8] = include_bytes!("../../tests/fixtures/smaller-than-its-code.dsym");

#[test]
fn mach_o_dsym_may_be_smaller_than_the_code_it_describes() {
    assert_eq!(symbolize_in(DSYM, 0, &[0x289, 0x295]), vec![frame(3, 9), frame(4, 3)]);
    assert_eq!(symbolize_in(DSYM, 0x4000, &[0x4289]), vec![frame(3, 9)]);
}

#[test]
fn mach_o_debug_section_past_the_end_is_not_parsed() {
    let small = dsym(None);
    for image in [DSYM, &small] {
        assert!(macho::MachO::parse(image).is_some());
        assert!(macho::MachO::parse(&image[..image.len() - 1]).is_none(), "the last debug section is cut");
        assert_eq!(symbolize_in(&image[..image.len() - 1], 0, &[0x289, 0x1005]), vec![]);
    }
    let mut far = small.clone();
    far[32 + 72 + 40..][..8].copy_from_slice(&u64::MAX.to_le_bytes()); // the size of the first section
    assert!(macho::MachO::parse(&far).is_none(), "offset and size overflow");
}

#[test]
fn malformed_mach_o_is_not_parsed() {
    let mut image = dsym(Some([1; 16]));
    assert!(macho::MachO::parse(&image[..40]).is_none(), "load commands past the end");
    image[20..24].copy_from_slice(&u32::MAX.to_le_bytes()); // sizeofcmds
    assert!(macho::MachO::parse(&image).is_none());
    assert!(macho::MachO::parse(&0xcafe_babeu32.to_be_bytes()).is_none(), "fat files are not read");
    let mut zero = dsym(None);
    zero[36..40].copy_from_slice(&0u32.to_le_bytes()); // a zero-sized load command
    assert!(macho::MachO::parse(&zero).is_none());
}

/// A minimal ELF64 image with explicit section headers `(name, sh_type, sh_flags, sh_link, sh_entsize, data)`.
fn elf_image_ex(kind: u16, sections: &[(&str, u32, u64, u32, u64, Vec<u8>)]) -> Vec<u8> {
    let mut names = vec![0u8];
    let mut name_at = Vec::new();
    for (n, _, _, _, _, _) in sections {
        name_at.push(names.len() as u32);
        names.extend(n.as_bytes());
        names.push(0);
    }
    let shstr_name = names.len() as u32;
    names.extend(b".shstrtab\0");
    let mut image = vec![0u8; 64];
    let mut headers: Vec<(u32, u32, u64, u32, u64, usize, usize)> = Vec::new();
    for (i, (_, ty, flags, link, entsize, data)) in sections.iter().enumerate() {
        headers.push((name_at[i], *ty, *flags, *link, *entsize, image.len(), data.len()));
        image.extend(data);
    }
    headers.push((shstr_name, 3, 0, 0, 0, image.len(), names.len()));
    image.extend(&names);
    let shoff = image.len();
    image.extend([0u8; 64]); // null section header
    for (name, ty, flags, link, entsize, off, size) in &headers {
        let mut h = [0u8; 64];
        h[0..4].copy_from_slice(&name.to_le_bytes());
        h[4..8].copy_from_slice(&ty.to_le_bytes());
        h[8..16].copy_from_slice(&flags.to_le_bytes());
        h[0x18..0x20].copy_from_slice(&(*off as u64).to_le_bytes());
        h[0x20..0x28].copy_from_slice(&(*size as u64).to_le_bytes());
        h[0x28..0x2c].copy_from_slice(&link.to_le_bytes());
        h[0x38..0x40].copy_from_slice(&entsize.to_le_bytes());
        image.extend(h);
    }
    image[0..4].copy_from_slice(b"\x7fELF");
    image[4] = 2;
    image[5] = 1;
    image[16..18].copy_from_slice(&kind.to_le_bytes());
    image[0x28..0x30].copy_from_slice(&(shoff as u64).to_le_bytes());
    image[0x3a..0x3c].copy_from_slice(&64u16.to_le_bytes());
    image[0x3c..0x3e].copy_from_slice(&((headers.len() + 1) as u16).to_le_bytes());
    image[0x3e..0x40].copy_from_slice(&(headers.len() as u16).to_le_bytes());
    image
}

/// Build an ELF `.symtab` + `.strtab` containing a single `STT_FUNC` symbol.
fn symtab_for(name: &str, addr: u64, size: u64) -> (Vec<u8>, Vec<u8>) {
    let mut strtab = vec![0u8];
    let name_off = strtab.len() as u32;
    strtab.extend(name.as_bytes());
    strtab.push(0);
    let mut symtab = vec![0u8; 24]; // STN_UNDEF
    let mut sym = [0u8; 24];
    sym[0..4].copy_from_slice(&name_off.to_le_bytes());
    sym[4] = 0x12; // STB_GLOBAL | STT_FUNC
    sym[6..8].copy_from_slice(&1u16.to_le_bytes());
    sym[8..16].copy_from_slice(&addr.to_le_bytes());
    sym[16..24].copy_from_slice(&size.to_le_bytes());
    symtab.extend(sym);
    (symtab, strtab)
}

/// `.debug_line` unit carrying compile-time 1-based UTF-16 columns for a nonexistent `.ts` source file.
fn line_section_utf16(file: &str, rows: &[(u64, u32, u32)], end_addr: u64) -> Vec<u8> {
    let mut header = vec![1u8, 1, 1, 0xfb, 14, 13];
    header.extend([0u8, 1, 1, 1, 1, 0, 0, 0, 1, 0, 0, 1]);
    header.extend([1u8, 1, 0x08]);
    header.extend(uleb(1));
    header.extend(b".\0");
    header.extend([2u8, 1, 0x08, 2, 0x0b]);
    header.extend(uleb(1));
    header.extend(file.as_bytes());
    header.push(0);
    header.push(0);
    let mut program = Vec::new();
    let mut cur_line = 1i64;
    for &(addr, line, col) in rows {
        program.extend([0u8, 9, 2]);
        program.extend(addr.to_le_bytes());
        program.extend([4u8, 0]);
        program.push(5);
        program.extend(uleb(col as u64));
        let delta = line as i64 - cur_line;
        cur_line = line as i64;
        if delta != 0 {
            program.push(3);
            let mut v = delta;
            loop {
                let mut b = (v & 0x7f) as u8;
                v >>= 7;
                let done = (v == 0 && b & 0x40 == 0) || (v == -1 && b & 0x40 != 0);
                if !done {
                    b |= 0x80;
                }
                program.push(b);
                if done {
                    break;
                }
            }
        }
        program.push(1);
    }
    program.extend([0u8, 9, 2]);
    program.extend(end_addr.to_le_bytes());
    program.extend([0u8, 1, 1]);
    let mut unit = Vec::new();
    unit.extend(5u16.to_le_bytes());
    unit.extend([8u8, 0]);
    unit.extend((header.len() as u32).to_le_bytes());
    unit.extend(header);
    unit.extend(program);
    let mut out = (unit.len() as u32).to_le_bytes().to_vec();
    out.extend(unit);
    out
}

#[test]
fn compile_time_utf16_columns_are_returned_verbatim_without_source_files() {
    // Line 2 of the source above, a two-character name and a string with an emoji: UTF-16 columns 12 (`f`) and 20 (`x`), emitted directly into DWARF at compile
    // time. The path does not exist on disk: symbolization never reads `.ts` sources and returns the columns verbatim.
    let (abbrev, info) = info_sections();
    let missing_ts = "/nonexistent/deleted-source/main.ts";
    let line = line_section_utf16(missing_ts, &[(0x1000, 2, 12), (0x1010, 2, 20)], 0x1020);
    let image = elf_image(2, &[(".debug_line", line), (".debug_abbrev", abbrev), (".debug_info", info)]);
    let frames = symbolize_in(&image, 0, &[0x1005, 0x1015]);
    assert_eq!(
        frames,
        vec![
            Frame { function: "run".into(), file: missing_ts.into(), line: 2, column: 12, makes_error: false, library: false, awaiting: false },
            Frame { function: "run".into(), file: missing_ts.into(), line: 2, column: 20, makes_error: false, library: false, awaiting: false },
        ]
    );
    assert_eq!(
        format(&frames),
        format!("    at run ({missing_ts}:2:12)\n    at run ({missing_ts}:2:20)\n")
    );
}

#[test]
fn compressed_debug_sections_fall_back_to_symbol_names_without_panicking() {
    const SHF_COMPRESSED: u64 = 0x800;
    let garbage = vec![0x78, 0x9c, 0xff, 0x00, 0xde, 0xad, 0xbe, 0xef];
    let (abbrev, info) = info_sections();

    // Case 1: `.debug_line` has SHF_COMPRESSED, `.debug_info` is uncompressed -> falls back to DW_TAG_subprogram name.
    let img_line_compressed = elf_image_ex(
        2,
        &[
            (".debug_line", 1, SHF_COMPRESSED, 0, 0, garbage.clone()),
            (".debug_abbrev", 1, 0, 0, 0, abbrev.clone()),
            (".debug_info", 1, 0, 0, 0, info.clone()),
        ],
    );
    let f1 = symbolize_in(&img_line_compressed, 0, &[0x1005]);
    assert_eq!(f1, vec![Frame { function: "run".into(), file: String::new(), line: 0, column: 0, makes_error: false, library: false, awaiting: false }]);
    assert_eq!(format(&f1), "    at run\n");

    // Case 2: Both `.debug_line` and `.debug_info` are SHF_COMPRESSED -> falls back to ELF `.symtab` STT_FUNC name.
    let (symtab, strtab) = symtab_for("run", 0x1000, 0x20);
    // Section indices (1-based because section 0 is SHT_NULL): 1=.debug_line, 2=.debug_info, 3=.symtab (sh_link=4), 4=.strtab
    let img_all_compressed = elf_image_ex(
        2,
        &[
            (".debug_line", 1, SHF_COMPRESSED, 0, 0, garbage.clone()),
            (".debug_info", 1, SHF_COMPRESSED, 0, 0, garbage.clone()),
            (".symtab", 2, 0, 4, 24, symtab.clone()),
            (".strtab", 3, 0, 0, 0, strtab.clone()),
        ],
    );
    let f2 = symbolize_in(&img_all_compressed, 0, &[0x1005]);
    assert_eq!(f2, vec![Frame { function: "run".into(), file: String::new(), line: 0, column: 0, makes_error: false, library: false, awaiting: false }]);
    assert_eq!(format(&f2), "    at run\n");

    // Case 3: GNU `.zdebug_line` -> detected as compressed debug, falls back to `.symtab`.
    let img_zdebug = elf_image_ex(
        2,
        &[
            (".zdebug_line", 1, 0, 0, 0, garbage.clone()),
            (".symtab", 2, 0, 3, 24, symtab.clone()),
            (".strtab", 3, 0, 0, 0, strtab.clone()),
        ],
    );
    assert_eq!(symbolize_in(&img_zdebug, 0, &[0x1005]), f2);

    // Case 4: Compressed debug with no `.debug_info` and no `.symtab` -> empty, no panic.
    let img_stripped = elf_image_ex(2, &[(".debug_line", 1, SHF_COMPRESSED, 0, 0, garbage.clone())]);
    assert_eq!(symbolize_in(&img_stripped, 0, &[0x1005]), vec![]);

    // Case 5: No debug sections at all (e.g. `--no-line-tables`), even with `.symtab` -> stays empty.
    let img_no_debug = elf_image_ex(
        2,
        &[
            (".symtab", 2, 0, 2, 24, symtab),
            (".strtab", 3, 0, 0, 0, strtab),
        ],
    );
    assert_eq!(symbolize_in(&img_no_debug, 0, &[0x1005]), vec![]);

    // Case 6: Mach-O `__DWARF,__zdebug_line` + uncompressed `__debug_info` -> falls back to subprogram name.
    let macho_zdebug = macho_image(
        None,
        "__DWARF",
        &[("__zdebug_line", garbage), ("__debug_abbrev", abbrev), ("__debug_info", info)],
    );
    assert_eq!(symbolize_in(&macho_zdebug, 0, &[0x1005]), f1);
}

#[test]
fn malformed_elf_and_dwarf_inputs_never_panic() {
    // Truncated ELF header / tiny shentsize / out-of-range shstrndx
    let mut bad_elf = elf_image(2, &[(".text", vec![0x90])]);
    bad_elf[0x3a..0x3c].copy_from_slice(&16u16.to_le_bytes());
    assert!(elf::Elf::parse(&bad_elf).is_none());

    // DWARF line unit claiming length past section end, and extended opcode with zero length
    let bad_line = vec![0xff, 0x00, 0x00, 0x00, 5, 0];
    let img_bad_line = elf_image(2, &[(".debug_line", bad_line)]);
    assert_eq!(symbolize_in(&img_bad_line, 0, &[0x1005]), vec![]);

    // DWARF 5 line header with empty format and huge entry count (must not loop or OOM)
    let mut bad_entries = vec![
        5, 0, 8, 0, // version 5, addr_size 8, seg_size 0
        16, 0, 0, 0, // header_length
        1, 1, 1, 0xfb, 14, 1, // min_inst..opcode_base=1 (no std opcode lengths)
        0, // dir format count = 0
        0xff, 0xff, 0xff, 0x7f, // dir count = huge
    ];
    let mut unit = (bad_entries.len() as u32).to_le_bytes().to_vec();
    unit.append(&mut bad_entries);
    let img_bad_entries = elf_image(2, &[(".debug_line", unit)]);
    assert_eq!(symbolize_in(&img_bad_entries, 0, &[0x1005]), vec![]);
}

#[test]
fn an_executable_without_line_tables_leaves_the_place_to_its_dsym() {
    let exe = macho_image(Some([7; 16]), "__TEXT", &[]);
    assert!(Tables::of_image(&exe, 0, &[0x1005]).is_none());
    assert!(Tables::of_image(&dsym(Some([7; 16])), 0, &[0x1005]).is_some());
}
