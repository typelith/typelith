//! Linux boundary of crates/lapis-av/native/lapis_av.h. Only owned packets leave the decoder.
use super::{yuv::{Format, Picture, Plane}, submit, visible};
use libloading::Library;
use std::{cell::UnsafeCell, ffi::{c_void, CStr}, panic::{catch_unwind, AssertUnwindSafe}, path::PathBuf, ptr, slice};

type Handle = *mut c_void;
pub trait Input {
    fn size(&self) -> i64;
    fn read(&mut self, bytes: &mut [u8]) -> Result<usize, String>;
    fn seek(&mut self, offset: i64) -> bool;
    fn failure(&self) -> Option<&str> { None }
}

#[repr(C)]
struct Source {
    opaque: Handle,
    read: unsafe extern "C" fn(Handle, *mut u8, i32) -> i32,
    seek: unsafe extern "C" fn(Handle, i64) -> i32,
    size: i64,
}
#[repr(C)]
struct Options { width: i32, height: i32, rate: i32, channels: i32, threads: i32, video: i32, audio: i32 }
#[repr(C)]
#[derive(Clone, Copy, Default)]
pub struct Info {
    pub duration: i64, pub seekable: i32, pub video: i32, pub audio: i32,
    pub width: i32, pub height: i32, pub turns: i32,
    names: [[u8; 32]; 3],
    transfer: i32, refused: i32,
}
impl Info {
    fn refusal(&self, kind: i32, size: bool) -> String {
        let [container, video, audio] = self.names.each_ref().map(|s|
            CStr::from_bytes_until_nul(s).ok().and_then(|s| s.to_str().ok()).unwrap_or(""));
        let (reason, message) = match kind {
            1 if size => ("size", format!("video picture {}x{} is too large", self.width, self.height)),
            1 => ("video-codec", format!("the video codec {video} is not supported")),
            2 => ("audio-codec", format!("the audio codec {audio} is not supported")),
            3 => ("transfer", "HDR (PQ) video is not supported".into()),
            _ if container.is_empty() => ("container", "unknown media container".into()),
            _ => return "UNSUPPORTED_OPTION:no supported media track".into(),
        };
        let transfer = match self.transfer { 0 => "sdr", 1 => "pq", 2 => "hlg", _ => "" };
        // Private header before the colon. Names are library identifiers, never input text.
        format!("UNSUPPORTED_OPTION\t{reason}\t{container}\t{video}\t{audio}\t{transfer}\t{}\t{}:{message}", self.width, self.height)
    }
}
#[repr(C)]
#[derive(Default)]
struct Output {
    kind: i32, pts: i64, width: i32, height: i32, planes: [*const u8; 3], strides: [i32; 3],
    step: i32, bits: i32, cw: i32, ch: i32, matrix: i32, full: i32, transfer: i32,
    samples: *const f32, frames: i32,
}
pub struct Api {
    open: unsafe extern "C" fn(*const Source, *const Options, *mut Handle, *mut Info) -> i32,
    next: unsafe extern "C" fn(Handle, *mut Output) -> i32,
    seek: unsafe extern "C" fn(Handle, i64) -> i32,
    close: unsafe extern "C" fn(Handle),
    _library: Library,
}
impl Api {
    pub fn load() -> Result<Self, String> {
        const NAME: &str = "liblapis_av.so";
        let mut paths = Vec::new();
        if let Ok(exe) = std::env::current_exe() { paths.push(exe.with_file_name(NAME)); }
        if let Some(path) = std::env::var_os("LAPIS_AV_LIB") { paths.push(PathBuf::from(path)); }
        if let Some(home) = std::env::var_os("LITH_HOME") {
            paths.push(PathBuf::from(home).join(format!("lib/lith/{}-unknown-linux-gnu/{NAME}", std::env::consts::ARCH)));
        }
        let mut errors = Vec::new();
        for path in paths {
            let Ok(path) = std::path::absolute(path) else { continue };
            // SAFETY: explicit deployment paths only. Check the ABI before using any layout.
            let load = || unsafe {
                let lib = Library::new(&path).map_err(|e| e.to_string())?;
                macro_rules! sym { ($name:literal) => { *lib.get($name).map_err(|e| e.to_string())? } }
                let abi: unsafe extern "C" fn() -> i32 = sym!(b"lav_abi");
                if abi() != 2 { return Err("unsupported lav ABI".to_string()); }
                Ok(Self { open: sym!(b"lav_open"), next: sym!(b"lav_next"), seek: sym!(b"lav_seek"),
                    close: sym!(b"lav_close"), _library: lib })
            };
            match load() {
                Ok(api) => return Ok(api),
                Err(e) => errors.push(format!("{}: {e}", path.display())),
            }
        }
        Err(format!("HARDWARE_UNAVAILABLE:{NAME}: {}", errors.join(", ")))
    }
}

pub enum Packet { Sound(i64, Vec<f32>), Image(Frame), End }
pub struct Frame {
    pub pts: i64,
    size: (usize, usize),
    planes: [Vec<u8>; 3],
    format: Format,
}
impl Frame {
    pub fn bytes(&self) -> usize { self.planes.iter().map(Vec::len).sum() }
    pub fn show(&self, slot: u32, turns: u32) -> bool {
        if !visible(slot) { return false; }
        let (width, height) = self.size;
        let step = self.format.bits.div_ceil(8) as usize;
        let plane = |i: usize, w| Plane { data: self.planes[i].as_slice(), stride: w * step, step };
        let cw = width.div_ceil(1 << self.format.chroma_w);
        let p = Picture { width, height, y: plane(0, width), u: plane(1, cw), v: plane(2, cw) };
        let (w, h) = p.turned(turns);
        submit(slot, w, h, |out| p.draw_format(turns, false, self.format, out))
    }
}
impl Output {
    // SAFETY: lav_next succeeded and the decoder has not been called again. Copy only live samples.
    unsafe fn own(self) -> Result<Packet, String> {
        let bad = "INTERNAL:invalid decoder output";
        if self.kind == 2 {
            if self.samples.is_null() || !(1..=384000).contains(&self.frames) { return Err(bad.into()); }
            return Ok(Packet::Sound(self.pts, slice::from_raw_parts(self.samples, self.frames as usize * 2).to_vec()));
        }
        if self.kind != 1 || !(1..=3840).contains(&self.width) || !(1..=2160).contains(&self.height)
            || !matches!(self.bits, 8 | 10 | 12) || !matches!(self.cw, 0..=1) || !matches!(self.ch, 0..=1)
            || self.planes[0].is_null() { return Err(bad.into()); }
        let (w, h) = (self.width as usize, self.height as usize);
        let bytes = (self.bits as usize).div_ceil(8);
        let mut planes = [Vec::new(), Vec::new(), Vec::new()];
        for (i, dest) in planes.iter_mut().enumerate() {
            if i != 0 && self.planes[1].is_null() { break; }
            let (cols, rows, step) = if i == 0 { (w, h, bytes) }
                else { (w.div_ceil(1 << self.cw), h.div_ceil(1 << self.ch), self.step as usize) };
            let packed = i == 2 && self.planes[2].is_null();
            let n = if packed { 1 } else { i };
            let stride = self.strides[n];
            if !(bytes..=2 * bytes).contains(&step) || (packed && step != 2 * bytes)
                || (stride.unsigned_abs() as usize) < (cols - 1) * step + bytes * (1 + usize::from(packed)) { return Err(bad.into()); }
            dest.reserve(cols * rows * bytes);
            for row in 0..rows {
                let start = self.planes[n].offset(row as isize * stride as isize).add(if packed { bytes } else { 0 });
                if step == bytes { dest.extend_from_slice(slice::from_raw_parts(start, cols * bytes)); }
                else { for x in 0..cols { dest.extend_from_slice(slice::from_raw_parts(start.add(x * step), bytes)); } }
            }
        }
        Ok(Packet::Image(Frame { pts: self.pts, size: (w, h), planes, format: Format {
            bits: self.bits as u32, chroma_w: self.cw as u32, chroma_h: self.ch as u32,
            matrix: if self.transfer == 2 { 2020 } else { self.matrix as u32 }, full: self.full != 0 } }))
    }
}

pub struct Decoder<I> {
    api: Api, handle: Handle, _source: Box<Source>, _input: Box<UnsafeCell<I>>, pub info: Info,
}
// SAFETY: lav has no thread affinity. Moving its sole owner preserves the boxed callback
// addresses. Calls require exclusive access and all borrowed output is copied before return.
unsafe impl<I: Send> Send for Decoder<I> {}
impl<I: Input> Decoder<I> {
    pub fn open(api: Api, input: I, rate: u32, video: bool, sound: bool) -> Result<Self, String> {
        // SAFETY: one lav reader. Both boxes and the loaded library outlive lav_close.
        unsafe extern "C" fn read<I: Input>(p: Handle, dst: *mut u8, n: i32) -> i32 {
            if n <= 0 || dst.is_null() { return -1; }
            catch_unwind(AssertUnwindSafe(|| (*p.cast::<I>()).read(slice::from_raw_parts_mut(dst, n as usize))))
                .ok().and_then(Result::ok).map_or(-1, |v| v as i32)
        }
        unsafe extern "C" fn seek<I: Input>(p: Handle, offset: i64) -> i32 {
            i32::from(catch_unwind(AssertUnwindSafe(|| (*p.cast::<I>()).seek(offset))).unwrap_or(false))
        }
        let size = input.size();
        let input = Box::new(UnsafeCell::new(input));
        let source = Box::new(Source { opaque: input.get().cast(), read: read::<I>, seek: seek::<I>, size });
        let opts = Options { width: 3840, height: 2160, rate: rate as i32, channels: 2, threads: 2, video: video.into(), audio: sound.into() };
        let mut d = Self { api, handle: ptr::null_mut(), _source: source, _input: input, info: Info::default() };
        let code = unsafe { (d.api.open)(&*d._source, &opts, &mut d.handle, &mut d.info) };
        if code != 0 || d.handle.is_null() { return Err(d.error(code, d.info.refused)); }
        if d._source.size < 0 { d.info.seekable = 0; }
        Ok(d)
    }
    fn error(&mut self, code: i32, kind: i32) -> String {
        match code {
            -2 => return self.info.refusal(kind, false),
            -3 if kind == 1 => return self.info.refusal(kind, true),
            -1 => "CORRUPT:invalid or damaged media",
            -3 => "TOO_LARGE:media exceeds a decoding limit",
            -4 => self._input.get_mut().failure().unwrap_or("INTERNAL:media source failed"),
            -5 => "INTERNAL:out of memory decoding media",
            _ => "INTERNAL:invalid decoder result",
        }.into()
    }
    pub fn packet(&mut self) -> Result<Packet, String> {
        let mut out = Output::default();
        let code = unsafe { (self.api.next)(self.handle, &mut out) };
        if out.kind == 1 {
            if out.transfer >= 0 { self.info.transfer = out.transfer; }
            if out.width > 0 && out.height > 0 { (self.info.width, self.info.height) = (out.width, out.height); }
            if out.transfer == 1 && matches!(code, 0 | -2) { return Err(self.info.refusal(3, false)); }
        }
        match code {
            0 => unsafe { out.own() }, 1 => Ok(Packet::End), e => Err(self.error(e, out.kind)),
        }
    }
    pub fn seek(&mut self, us: i64) -> Result<(), String> {
        if self.info.seekable == 0 { return Err("UNSUPPORTED_OPTION:source cannot seek".into()); }
        let code = unsafe { (self.api.seek)(self.handle, us) };
        if matches!(code, 0 | 1) { Ok(()) } else { Err(self.error(code, 0)) }
    }
}
impl<I> Drop for Decoder<I> {
    fn drop(&mut self) {
        if !self.handle.is_null() { unsafe { (self.api.close)(self.handle) }; }
    }
}
