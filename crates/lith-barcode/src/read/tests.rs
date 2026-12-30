//! The codes of `tests/fixtures/` were made by another encoder: `qrencode -t ASCII -m 0` (libqrencode 4.1.1), a digit for each module.
//! `terminal-*.txt` hold a text, then its code as half blocks, the way a program prints it in a terminal.
use super::*;

const LINK: (&str, &str) = (include_str!("../../tests/fixtures/link.txt"),
    "example-link://pair?host=box-1.example.local:8443&key=Zm9vYmFyYmF6cXV4Zm9vYmFyYmF6cXV4&code=493817");

/// Every candidate is tried: what a picture holds does not depend on how busy the machine is.
fn read_all(luma: &Luma) -> Option<String> {
    read_within(luma, Duration::MAX)
}

struct Picture {
    width: usize,
    height: usize,
    data: Vec<u8>,
}
impl Picture {
    fn new(width: usize, height: usize, f: impl Fn(f32, f32) -> f32) -> Self {
        let data = (0..width * height).map(|i| f((i % width) as f32 + 0.5, (i / width) as f32 + 0.5).clamp(0., 255.) as u8).collect();
        Self { width, height, data }
    }
    fn read(&self) -> Option<String> {
        read_all(&Luma::new(&self.data, self.width, self.height, self.width).unwrap())
    }
    /// The mean over (2r + 1)² pixels, twice.
    fn blurred(&self, r: usize) -> Self {
        let pass = |from: &[u8]| -> Vec<u8> {
            (0..from.len()).map(|i| {
                let (x, y) = (i % self.width, i / self.width);
                let (xs, ys) = (x.saturating_sub(r)..(x + r + 1).min(self.width), y.saturating_sub(r)..(y + r + 1).min(self.height));
                let n = xs.len() * ys.len();
                (ys.flat_map(|y| xs.clone().map(move |x| u32::from(from[y * self.width + x]))).sum::<u32>() / n as u32) as u8
            }).collect()
        };
        Self { data: pass(&pass(&self.data)), ..*self }
    }
}

/// Dark modules, with (0, 0) at the code's corner and 1 for a module; light outside.
fn code(text: &str) -> (usize, impl Fn(f32, f32) -> bool + use<>) {
    let rows: Vec<Vec<bool>> = text.lines().map(|l| l.bytes().map(|b| b == b'1').collect()).collect();
    let size = rows.len();
    (size, move |x: f32, y: f32| x >= 0. && y >= 0. && rows.get(y as usize).and_then(|r| r.get(x as usize)).copied().unwrap_or(false))
}

/// 1280 × 720 with the code in the middle, `module` pixels a module, on a paper with a quiet zone, on a shaded table.
/// `place` takes pixels from the middle of the picture to pixels from the middle of the code.
fn frame(text: &str, module: f32, (dark, light): (f32, f32), place: impl Fn(f32, f32) -> (f32, f32)) -> Picture {
    let (size, is_dark) = code(text);
    let middle = size as f32 / 2.;
    Picture::new(1280, 720, |x, y| {
        let (u, v) = place(x - 640., y - 360.);
        let (u, v) = (u / module, v / module);
        if u.abs().max(v.abs()) > middle + 4. { 90. + x / 20. + y / 30. }
        else if is_dark(u + middle, v + middle) { dark } else { light }
    })
}
fn flat(x: f32, y: f32) -> (f32, f32) {
    (x, y)
}
fn turned(degrees: f32) -> impl Fn(f32, f32) -> (f32, f32) {
    let (s, c) = degrees.to_radians().sin_cos();
    move |x, y| (x * c + y * s, y * c - x * s)
}
const INK: (f32, f32) = (30., 220.);

#[track_caller]
fn reads(name: &str, p: &Picture, (_, text): (&str, &str)) {
    assert_eq!(p.read().as_deref(), Some(text), "{name}");
}

#[test]
fn sizes_and_angles() {
    for module in [2., 3., 4.5, 7., 11., 14.] {
        reads(&format!("{module} pixels"), &frame(LINK.0, module, INK, flat), LINK);
    }
    for degrees in [5., 12., 30., 45., 90., 135., 180., 200., 270., 340.] {
        reads(&format!("{degrees} degrees"), &frame(LINK.0, 8., INK, turned(degrees)), LINK);
    }
}

#[test]
fn seen_from_the_side() {
    for (lean_x, lean_y) in [(0.0006, 0.), (-0.0006, 0.), (0., 0.0008), (0.0005, 0.0005)] {
        reads(&format!("{lean_x} {lean_y}"), &frame(LINK.0, 9., INK, |x, y| {
            let w = 1. + x * lean_x + y * lean_y;
            (x / w, y / w)
        }), LINK);
    }
}

#[test]
fn light_on_dark_faint_and_out_of_focus() {
    reads("light on dark", &frame(LINK.0, 7., (225., 25.), flat), LINK);
    reads("faint", &frame(LINK.0, 7., (90., 170.), flat), LINK);
    for r in [1, 2, 3] {
        reads(&format!("blur {r}"), &frame(LINK.0, 8., INK, flat).blurred(r), LINK);
    }
}

/// A photo of a code of half blocks, as `qrencode -t UTF8` prints them: two modules in a character cell that is not quite square, and a gap of
/// the terminal's background between the lines. Dark and light terminals; printed as is and inverted (`UTF8i`).
#[test]
fn printed_in_a_terminal() {
    let (size, is_dark) = code(LINK.0);
    for (background, ink) in [(30., 215.), (235., 40.)] {
        for inverted in [false, true] {
            for (width, height, gap) in [(9., 19., 0.), (9., 19., 1.), (7., 15., 1.), (10., 21., 2.)] {
                let left = (1280. - size as f32 * width) / 2.;
                let top = (720. - size as f32 * height / 2.) / 2.;
                let p = Picture::new(1280, 720, |x, y| {
                    let (u, v) = ((x - left) / width, (y - top) / (height / 2.));
                    let printed = u.min(v) >= -4. && u.max(v) < size as f32 + 4. && (is_dark(u, v) == inverted);
                    if printed && (y - top).rem_euclid(height) < height - gap { ink } else { background }
                });
                let name = format!("background {background}, inverted {inverted}, {width}x{height}, gap {gap}");
                reads(&name, &p, LINK);
                reads(&format!("{name}, out of focus"), &p.blurred(1), LINK);
            }
        }
    }
}

/// A photo of a code printed in a terminal: `cell` is a character's size, of which the lowest `gap` rows are the terminal's own `theme` colour, as is
/// everything around the code. Where the window is small a program prints a `margin` of 2 instead of 4. The code itself is black on white in every theme.
fn console(printed: &str, margin: usize, cell: (f32, f32), gap: f32, theme: f32, place: impl Fn(f32, f32) -> (f32, f32)) -> (Picture, &str) {
    let (text, code) = printed.split_once('\n').unwrap();
    let mut lines: Vec<Vec<char>> = code.lines().map(|l| l.strip_prefix("\x1b[38;5;16;48;5;231m").and_then(|l| l.strip_suffix("\x1b[0m")).unwrap().chars().collect()).collect();
    let cut = 4 - margin;
    lines = lines[cut / 2..lines.len() - cut / 2].iter().map(|l| l[cut..l.len() - cut].to_vec()).collect();
    let (width, height) = (lines[0].len() as f32 * cell.0, lines.len() as f32 * cell.1);
    let picture = Picture::new(1280, 720, |x, y| {
        let (x, y) = place(x - 640., y - 360.);
        let (x, y) = (x + width / 2., y + height / 2.);
        let row = y.rem_euclid(cell.1);
        if x < 0. || y < 0. || x >= width || y >= height || row >= cell.1 - gap { return theme }
        let ink = match lines[(y / cell.1) as usize][(x / cell.0) as usize] {
            '█' => true,
            '▀' => row < cell.1 / 2.,
            '▄' => row >= cell.1 / 2.,
            _ => false,
        };
        if ink { 12. } else { 240. }
    });
    (picture, text)
}

#[test]
fn codes_printed_in_a_terminal() {
    // The first has letters and digits, then a name in UTF-8 that is marked as such (ECI 26).
    let codes = [include_str!("../../tests/fixtures/terminal-name.txt"), include_str!("../../tests/fixtures/terminal-ipv6.txt")];
    assert!(codes[0].lines().next().unwrap().ends_with("书房 desk"));
    let lean = |x: f32, y: f32| { let w = 1. + x * 0.0005 + y * 0.0004; (x / w, y / w) };
    for (n, printed) in codes.into_iter().enumerate() {
        for theme in [20., 250.] {
            for (cell, gap) in [((9., 19.), 0.), ((9., 19.), 1.), ((12., 25.), 1.), ((12., 25.), 2.), ((14., 28.), 3.)] {
                let name = format!("code {n}, theme {theme}, cell {cell:?}, gap {gap}");
                let check = |how: &str, (p, text): (Picture, &str)| reads(&format!("{name}, {how}"), &p, ("", text));
                check("a margin of 2", console(printed, 2, cell, gap, theme, flat));
                check("straight", console(printed, 4, cell, gap, theme, flat));
                if gap == 3. { continue } // only seen from the front; the code is also too large to lean in this picture
                check("a margin of 2, from the side", console(printed, 2, cell, gap, theme, lean));
                check("turned", console(printed, 4, cell, gap, theme, turned(8.)));
                check("on its side", console(printed, 4, cell, gap, theme, turned(90.)));
                check("from the side", console(printed, 4, cell, gap, theme, lean));
                let (p, text) = console(printed, 4, cell, gap, theme, flat);
                check("out of focus", (p.blurred(1), text));
                let (p, text) = console(printed, 4, cell, gap, theme, lean);
                check("from the side and out of focus", (p.blurred(1), text));
            }
        }
    }
}

#[test]
fn other_texts() {
    reads("Chinese", &frame(include_str!("../../tests/fixtures/chinese.txt"), 9., INK, flat), ("", "配对 – 控制台"));
    // version 40: 177 modules
    reads("largest", &frame(include_str!("../../tests/fixtures/largest.txt"), 3.5, INK, flat), ("", &"x".repeat(2300)));
}

#[test]
fn a_plane_with_padding_and_a_short_last_row() {
    let p = frame(LINK.0, 5., INK, flat);
    let mut plane: Vec<u8> = p.data.chunks(1280).flat_map(|row| row.iter().copied().chain([0xa5; 64])).collect();
    plane.truncate(plane.len() - 64);
    assert_eq!(read_all(&Luma::new(&plane, 1280, 720, 1344).unwrap()).as_deref(), Some(LINK.1));
    for (len, width, height, stride) in [(plane.len() - 1, 1280, 720, 1344), (100, 0, 10, 10), (100, 10, 0, 10), (100, 10, 10, 9), (1 << 20, 5000, 1, 5000),
        (100, usize::MAX, usize::MAX, usize::MAX)] {
        assert!(Luma::new(&vec![0; len], width, height, stride).is_none(), "{len} {width} {height} {stride}");
    }
}

#[test]
fn no_candidate_is_begun_after_the_time() {
    let p = frame(LINK.0, 8., INK, flat);
    let luma = Luma::new(&p.data, p.width, p.height, p.width).unwrap();
    assert_eq!(read_all(&luma).as_deref(), Some(LINK.1));
    assert_eq!(read_within(&luma, Duration::ZERO), None);
}

/// xorshift: the same pictures every time
struct Random(u32);
impl Random {
    fn next(&mut self) -> u32 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 17;
        self.0 ^= self.0 << 5;
        self.0
    }
    fn below(&mut self, n: usize) -> usize {
        self.next() as usize % n
    }
}

/// The processor time of this thread, which is what a look costs: the reader runs on it alone and never waits, and other programs
/// on the machine take none of it. Windows measures the clock.
fn busy() -> Duration {
    #[cfg(unix)]
    {
        let t = rustix::time::clock_gettime(rustix::time::ClockId::ThreadCPUTime);
        Duration::new(t.tv_sec as u64, t.tv_nsec as u32)
    }
    #[cfg(not(unix))]
    {
        static START: std::sync::OnceLock<std::time::Instant> = std::sync::OnceLock::new();
        START.get_or_init(std::time::Instant::now).elapsed()
    }
}

/// No picture may end the program or keep it busy: a look works for at most [`TIME`] after the picture is prepared, and one step more. That
/// is little in the optimized build that programs get; without optimizations the test is only about the end.
#[test]
fn hostile_pictures() {
    let mut r = Random(0x1234_5678);
    let (size, is_dark) = code(LINK.0);
    let mut slowest = (std::time::Duration::ZERO, String::new());
    let mut look_at = |name: String, p: &Picture| {
        let luma = Luma::new(&p.data, p.width, p.height, p.width).unwrap();
        for (i, &l) in LOOKS.as_flattened().iter().enumerate() {
            let start = busy();
            let _ = look(&luma, l);
            slowest = std::mem::take(&mut slowest).max((busy() - start, format!("{name}, look {i}")));
        }
    };
    for (width, height) in [(1, 1), (2, 2), (3, 1), (1, 720), (1280, 1), (5, 5), (12, 13), (20, 20), (41, 41), (4096, 3)] {
        for fill in [0, 1, 128, 255] {
            look_at(format!("{width}x{height} of {fill}"), &Picture { width, height, data: vec![fill; width * height] });
        }
        let data = (0..width * height).map(|_| r.next() as u8).collect();
        look_at(format!("{width}x{height} noise"), &Picture { width, height, data });
    }
    // full of finder patterns, of whole codes, of stripes
    for module in [1, 2, 3, 5] {
        let finder = |x: usize, y: usize| { let d = (x % 8).abs_diff(3).max((y % 8).abs_diff(3)); d == 3 || d <= 1 };
        look_at(format!("finder patterns {module}"), &Picture::new(1280, 720, |x, y| if finder(x as usize / module, y as usize / module) { 0. } else { 255. }));
        look_at(format!("codes {module}"), &Picture::new(1280, 720, |x, y| {
            let at = |v: f32| (v as usize / module % (size + 2)) as f32;
            if is_dark(at(x), at(y)) { 0. } else { 255. }
        }));
        look_at(format!("stripes {module}"), &Picture::new(1280, 720, |x, y| if (x as usize / module + y as usize / (3 * module)).is_multiple_of(2) { 0. } else { 255. }));
    }
    // damaged codes: patches of noise, other modules, cut off
    let good = frame(LINK.0, 6., INK, flat);
    for round in 0..12 {
        let mut data = good.data.clone();
        for _ in 0..1 + r.below(30) {
            let (x, y, w, h) = (500 + r.below(280), 220 + r.below(280), 1 + r.below(60), 1 + r.below(60));
            let fill = r.next();
            for row in y..y + h {
                for p in &mut data[row * 1280 + x..][..w] { *p = if fill.is_multiple_of(3) { r.next() as u8 } else { fill as u8 } }
            }
        }
        look_at(format!("damaged {round}"), &Picture { width: 1280, height: 720, data });
        let cut = 500 + r.below(280);
        look_at(format!("cut {round}"), &Picture::new(cut, 700, |x, y| f32::from(good.data[y as usize * 1280 + x as usize])));
    }
    let (time, name) = slowest;
    eprintln!("slowest: {time:?} for {name}");
    let limit = if cfg!(debug_assertions) { 40 * TIME } else { 3 * TIME };
    assert!(time < limit, "{time:?} for {name}");
}
