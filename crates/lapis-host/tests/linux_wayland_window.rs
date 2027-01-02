//! A Wayland window under a headless sway of the test's own, driven by a virtual keyboard and pointer: what a held key repeats, and
//! the popup menu at three scales. Needs `sway`, `swaymsg` and `grim` on PATH and libxkbcommon:
//! `cargo test -p lapis-host --test linux_wayland_window -- --ignored`.
#![cfg(target_os = "linux")]
use lapis_host::linux::{Protocol, Window};
use rustix::net::{sendmsg, SendAncillaryBuffer, SendAncillaryMessage, SendFlags};
use std::collections::HashMap;
use std::io::{IoSlice, Read, Write};
use std::mem::MaybeUninit;
use std::os::fd::{AsFd, OwnedFd};
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

struct Sway(Child, PathBuf);
impl Drop for Sway {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
        let _ = std::fs::remove_dir_all(&self.1);
    }
}

/// The compositor and the name of its display. The output is 600 x 480 pixels: whole points at every scale of the test.
fn start_sway(dir: &Path) -> (Sway, String) {
    std::fs::create_dir_all(dir).unwrap();
    std::fs::set_permissions(dir, std::os::unix::fs::PermissionsExt::from_mode(0o700)).unwrap();
    let config = dir.join("sway.conf");
    std::fs::write(&config, "output * resolution 600x480\nfor_window [title=\".*\"] floating enable, border none, move absolute position 0 0\n").unwrap();
    let child = Command::new("sway")
        .env_remove("DISPLAY")
        .env_remove("WAYLAND_DISPLAY")
        .envs([("WLR_BACKENDS", "headless"), ("WLR_LIBINPUT_NO_DEVICES", "1"), ("WLR_RENDERER", "pixman")])
        .env("XDG_RUNTIME_DIR", dir)
        .env("SWAYSOCK", dir.join("sway.sock"))
        .arg("-c")
        .arg(&config)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .expect("sway is required by this test (it is #[ignore]d by default)");
    let sway = Sway(child, dir.to_owned());
    let display = until("sway's sockets", || {
        let name = std::fs::read_dir(dir).unwrap().flatten().map(|e| e.file_name().to_string_lossy().into_owned())
            .find(|n| n.starts_with("wayland-") && !n.ends_with(".lock"));
        name.filter(|_| dir.join("sway.sock").exists())
    });
    (sway, display)
}

fn until<T>(what: &str, mut f: impl FnMut() -> Option<T>) -> T {
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        if let Some(v) = f() {
            return v;
        }
        assert!(Instant::now() < deadline, "timed out waiting for {what}");
        std::thread::sleep(Duration::from_millis(20));
    }
}

/// The input since the last call. Like an app's thread, it answers every barrier.
fn drain_inputs() -> Vec<lapis_host::input::Input> {
    let inputs = lapis_host::linux::drain_inputs();
    for i in inputs.iter().filter(|i| i.kind == lapis_host::IN_BARRIER) {
        lapis_host::text_edit::answer(i.a as u64);
    }
    inputs
}

/// The seat's devices: a client of its own with a virtual keyboard (zwp_virtual_keyboard_v1) and pointer (zwlr_virtual_pointer_v1).
struct Devices {
    sock: UnixStream,
    next: u32,
    seat: u32,
    keyboards: u32,
    keymap: String,
    keyboard: u32,
    pointer: u32,
    clock: Instant,
}
impl Devices {
    const REGISTRY: u32 = 2;

    fn new(socket: &Path, layout: &str) -> Self {
        let sock = UnixStream::connect(socket).unwrap();
        sock.set_read_timeout(Some(Duration::from_secs(10))).unwrap();
        let mut d = Self { sock, next: 3, seat: 0, keyboards: 0, keymap: String::new(), keyboard: 0, pointer: 0, clock: Instant::now() };
        d.send(1, 1, &[Self::REGISTRY], None); // wl_display.get_registry
        let globals = d.sync();
        d.seat = d.bind(&globals, "wl_seat");
        d.keyboards = d.bind(&globals, "zwp_virtual_keyboard_manager_v1");
        let pointers = d.bind(&globals, "zwlr_virtual_pointer_manager_v1");
        d.pointer = d.id();
        d.send(pointers, 0, &[d.seat, d.pointer], None);
        d.keymap = format!(
            "xkb_keymap {{ xkb_keycodes {{ include \"evdev\" }}; xkb_types {{ include \"complete\" }}; \
             xkb_compatibility {{ include \"complete\" }}; xkb_symbols {{ include \"pc+{layout}+inet(evdev)\" }}; }};\0"
        );
        d.plug_keyboard();
        d
    }
    fn plug_keyboard(&mut self) {
        self.keyboard = self.id();
        self.send(self.keyboards, 0, &[self.seat, self.keyboard], None);
        let file = rustix::fs::memfd_create("keymap", rustix::fs::MemfdFlags::CLOEXEC).unwrap();
        let mut file = std::fs::File::from(file);
        file.write_all(self.keymap.as_bytes()).unwrap();
        self.send(self.keyboard, 0, &[1, self.keymap.len() as u32], Some(file.into())); // XKB_V1
        self.sync();
    }
    fn unplug_keyboard(&mut self) {
        self.send(self.keyboard, 3, &[], None);
        self.sync();
    }
    fn id(&mut self) -> u32 {
        self.next += 1;
        self.next - 1
    }
    fn bind(&mut self, globals: &HashMap<String, u32>, interface: &str) -> u32 {
        let (name, id) = (*globals.get(interface).unwrap_or_else(|| panic!("no {interface}")), self.id());
        let mut args = vec![name, interface.len() as u32 + 1];
        let mut text = interface.as_bytes().to_vec();
        text.resize(interface.len() / 4 * 4 + 4, 0);
        args.extend(text.as_chunks::<4>().0.iter().map(|c| u32::from_ne_bytes(*c)));
        args.extend([1, id]);
        self.send(Self::REGISTRY, 0, &args, None);
        id
    }
    fn send(&self, object: u32, opcode: u32, args: &[u32], fd: Option<OwnedFd>) {
        let mut message = Vec::new();
        for word in [object, (8 + 4 * args.len() as u32) << 16 | opcode].iter().chain(args) {
            message.extend(word.to_ne_bytes());
        }
        let fds: Vec<_> = fd.iter().map(|f| f.as_fd()).collect();
        let mut space = [MaybeUninit::uninit(); rustix::cmsg_space!(ScmRights(1))];
        let mut control = SendAncillaryBuffer::new(&mut space);
        if !fds.is_empty() {
            assert!(control.push(SendAncillaryMessage::ScmRights(&fds)));
        }
        assert_eq!(sendmsg(&self.sock, &[IoSlice::new(&message)], &mut control, SendFlags::empty()).unwrap(), message.len());
    }
    /// The server has handled everything before; returns the globals it named meanwhile.
    fn sync(&mut self) -> HashMap<String, u32> {
        let done = self.id();
        self.send(1, 0, &[done], None);
        let mut globals = HashMap::new();
        loop {
            let mut head = [0; 8];
            self.sock.read_exact(&mut head).expect("sway answers");
            let word = |b: &[u8], at: usize| u32::from_ne_bytes(b[at..at + 4].try_into().unwrap());
            let (object, second) = (word(&head, 0), word(&head, 4));
            let mut body = vec![0; (second >> 16) as usize - 8];
            self.sock.read_exact(&mut body).unwrap();
            match (object, second & 0xffff) {
                (1, 0) => panic!("Wayland error: {}", String::from_utf8_lossy(&body[12..])),
                (Self::REGISTRY, 0) => {
                    let end = 8 + word(&body, 4) as usize - 1;
                    globals.insert(String::from_utf8_lossy(&body[8..end]).into_owned(), word(&body, 0));
                }
                (o, _) if o == done => return globals,
                _ => {}
            }
        }
    }
    fn time(&self) -> u32 {
        self.clock.elapsed().as_millis() as u32
    }
    /// An evdev code, and the modifiers that are down after it.
    fn key(&mut self, code: u32, down: bool, mods: u32) {
        self.send(self.keyboard, 1, &[self.time(), code, down.into()], None);
        self.send(self.keyboard, 2, &[mods, 0, 0, 0], None);
        self.sync();
    }
    /// A left click at a point of an output of `size` points.
    fn click(&mut self, at: (u32, u32), size: (u32, u32)) {
        self.send(self.pointer, 1, &[self.time(), at.0, at.1, size.0, size.1], None);
        self.send(self.pointer, 4, &[], None);
        self.sync();
        for state in [1, 0] {
            self.send(self.pointer, 2, &[self.time(), 0x110, state], None);
            self.send(self.pointer, 4, &[], None);
        }
        self.sync();
    }
}

/// The output's pixels: (width, RGB).
fn screenshot() -> (usize, Vec<u8>) {
    let out = Command::new("grim").args(["-t", "ppm", "-"]).output().expect("grim is required by this test");
    assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
    let mut fields = out.stdout.splitn(4, |b| b.is_ascii_whitespace());
    assert_eq!(fields.next(), Some(&b"P6"[..]));
    let width = std::str::from_utf8(fields.next().unwrap()).unwrap().parse().unwrap();
    let mut rest = fields.nth(1).unwrap().splitn(2, |b| b.is_ascii_whitespace());
    assert_eq!(rest.next(), Some(&b"255"[..]));
    (width, rest.next().unwrap().to_vec())
}

#[test]
#[ignore = "NOT RUN: no sway on the gate hosts: cargo test -p lapis-host --test linux_wayland_window -- --ignored"]
fn sway_window_repeats_held_keys_and_shows_sharp_menus() {
    let dir = PathBuf::from(format!("/tmp/lith-ww-{}", std::process::id()));
    let (_sway, display) = start_sway(&dir);
    std::env::remove_var("DISPLAY");
    std::env::set_var("XDG_RUNTIME_DIR", &dir);
    std::env::set_var("WAYLAND_DISPLAY", &display);
    std::env::set_var("SWAYSOCK", dir.join("sway.sock"));
    std::env::set_var("LITH_LINUX_DISPLAY", "wayland");
    let mut devices = Devices::new(&dir.join(&display), "de");
    let window = Window::open(296, 200, 0xff00_00ff).expect("Wayland window");
    assert_eq!(window.protocol(), Protocol::Wayland);
    let present = |scale: f64| {
        until("the window at its scale", || {
            let (w, h) = window.device_size()?;
            let shown = window.present(&vec![0xff00_00ff; (w * h) as usize], w, h);
            (shown && window.visible() && window.scale() == scale && (w, h) == ((296. * scale) as i32, (200. * scale) as i32)).then_some(())
        });
    };
    present(1.);

    // LH-14: AltGr + Q is "@" on a German keyboard. AltGr goes up first, so the key that goes up is a "q" by then.
    let (altgr, q, level3) = (100, 16, 0x80);
    let at_signs = || drain_inputs().into_iter().filter(|e| e.kind == lapis_host::IN_KEYDOWN && e.id == u64::from('@')).count();
    let mut held = 0;
    until("the keyboard's focus and a repeated @", || {
        if held == 0 {
            devices.key(altgr, true, level3);
            devices.key(q, true, level3);
            std::thread::sleep(Duration::from_millis(900)); // sway repeats after 600 ms
            held = at_signs();
            if held < 2 { devices.key(q, false, level3); devices.key(altgr, false, 0); }
        }
        (held >= 2).then_some(())
    });
    devices.key(altgr, false, 0);
    devices.key(q, false, 0);
    std::thread::sleep(Duration::from_millis(200));
    at_signs();
    std::thread::sleep(Duration::from_millis(500));
    assert_eq!(at_signs(), 0, "the key is up and goes on repeating");

    // LX-04: the seat's only keyboard goes, and another one comes.
    devices.unplug_keyboard();
    devices.plug_keyboard();
    until("a key of the new keyboard", || {
        devices.key(q, true, 0);
        devices.key(q, false, 0);
        drain_inputs().iter().any(|e| e.kind == lapis_host::IN_KEYDOWN && e.id == u64::from('q')).then_some(())
    });

    // LH-46: one mask pixel is one pixel of the screen, and a click picks the row under it.
    for (n, scale) in [1., 1.5, 2.].into_iter().enumerate() {
        let status = Command::new("swaymsg").args(["output", "*", "scale", &scale.to_string()]).stdout(Stdio::null()).status().unwrap();
        assert!(status.success());
        present(scale);
        let size = ((600. / scale) as u32, (480. / scale) as u32);
        devices.click((290, 190), size); // the menu's grab needs a press
        until("the press", || drain_inputs().iter().any(|e| e.kind == lapis_host::IN_DOWN).then_some(()));
        let request = n as u32 + 1;
        let row = n as u32 + 1;
        let rows = [-1., 0.].repeat(4);
        let strings = ["One", "Two", "Three", "Four"].iter().flat_map(|t| [t.to_string(), String::new(), String::new()]).collect();
        let menu = lapis_host::menu::Menu::decode(&lapis_host::session::current(), request, [4., 4.], &rows, strings).unwrap();
        assert!(window.popup_menu(menu, |_, w, h, _| (0..w * h).map(|i| if i % w % 2 == 0 { 255 } else { 0 }).collect()));
        let mut steps = Vec::new();
        until("a sharp menu", || {
            let (width, pixels) = screenshot();
            assert_eq!(width, 600);
            let y = ((4. + 15.) * scale) as usize;
            let at = |x: usize| i32::from(pixels[(y * width + x) * 3 + 1]);
            steps = (((4. + 20.) * scale) as usize..((4. + 100.) * scale) as usize).map(|x| (at(x) - at(x + 1)).abs()).collect::<Vec<_>>();
            (steps[0] > 60 && steps.iter().all(|s| *s == steps[0])).then_some(())
        });
        devices.click((4 + 50, 4 + 30 * row + 15), size);
        let reply = until("the menu's result", || drain_inputs().into_iter().find(|e| e.kind == lapis_host::menu::RESULT));
        assert_eq!((reply.id, reply.a), (u64::from(request), f64::from(row + 1)), "scale {scale}");
    }
}

/// While the app still lays out a new size, the window shows the old picture as it was, not stretched to the new size.
#[test]
#[ignore = "NOT RUN: no sway on the gate hosts: cargo test -p lapis-host --test linux_wayland_window -- --ignored --test-threads=1"]
fn a_picture_of_the_old_size_is_not_stretched() {
    let dir = PathBuf::from(format!("/tmp/lith-ws-{}", std::process::id()));
    let (_sway, display) = start_sway(&dir);
    std::env::remove_var("DISPLAY");
    std::env::set_var("XDG_RUNTIME_DIR", &dir);
    std::env::set_var("WAYLAND_DISPLAY", &display);
    std::env::set_var("SWAYSOCK", dir.join("sway.sock"));
    std::env::set_var("LITH_LINUX_DISPLAY", "wayland");
    let s = lapis_host::session::current();
    let window = Window::open(200, 100, 0xff00_00ff).expect("Wayland window");
    let draw = |seq: u64, (w, h): (i32, i32)| {
        s.set_scene(lapis_host::size_sync::Scene { seq, width: w.into(), height: h.into(), scale: 1. });
        until("a free buffer", || window.present(&vec![0xff00_00ff; (w * h) as usize], w, h).then_some(()));
        s.size_drawn(seq);
    };
    // How many pixels of a row are the window's. Sway may move it when it changes its size.
    let red = || {
        let (width, pixels) = screenshot();
        pixels[50 * width * 3..][..width * 3].as_chunks::<3>().0.iter().filter(|p| p[0] > 200 && p[1] < 50).count()
    };
    let first = until("the first size", || s.metrics()).seq;
    draw(first, (200, 100));
    until("the window", || (red() == 200).then_some(()));

    let status = Command::new("swaymsg").args(["[title=.*]", "resize", "set", "400", "100,", "move", "absolute", "position", "0", "0"]).stdout(Stdio::null()).status().unwrap();
    assert!(status.success());
    let second = until("the new size", || s.metrics().filter(|m| m.width == 400.)).seq;
    until("the wish for its picture", || s.awaited_size());
    draw(first, (200, 100));
    std::thread::sleep(Duration::from_millis(400)); // sway waits 200 ms at most for the answer
    assert_eq!(red(), 200, "the old picture in its own size");
    window.answer_late();
    draw(second, (400, 100));
    until("the new picture", || (red() == 400).then_some(()));
}

/// A compositor of the test's own, for what sway cannot do (a finger, no decorations): it records what the window asks and
/// says what the test says.
struct Fake {
    /// The connection's writer, once the window has connected.
    sock: Option<Arc<Mutex<UnixStream>>>,
    connected: std::sync::mpsc::Receiver<Arc<Mutex<UnixStream>>>,
    log: Arc<Mutex<Log>>,
    dir: PathBuf,
}
#[derive(Default)]
struct Log {
    objects: HashMap<u32, &'static str>,
    /// Every request: interface, object, opcode, arguments.
    requests: Vec<(&'static str, u32, u32, Vec<u32>)>,
}
const WINDOW: [(&str, u32); 4] = [("wl_compositor", 4), ("wl_shm", 1), ("xdg_wm_base", 1), ("wl_seat", 5)];
const SUBSURFACES: [(&str, u32); 2] = [("wl_subcompositor", 1), ("wp_viewporter", 1)];
const POINTER: u32 = 1;
const TOUCH: u32 = 4;

fn send(sock: &Mutex<UnixStream>, object: u32, opcode: u32, args: &[u32]) {
    let words = [object, (8 + 4 * args.len() as u32) << 16 | opcode];
    let message: Vec<u8> = words.iter().chain(args).flat_map(|w| w.to_ne_bytes()).collect();
    sock.lock().unwrap().write_all(&message).unwrap();
}

/// `wl_fixed`
fn fixed(v: i32) -> u32 {
    (v * 256) as u32
}

impl Fake {
    /// Listens as `WAYLAND_DISPLAY`; the next window connects to it.
    fn start(name: &str, globals: Vec<(&'static str, u32)>, seat: u32) -> Fake {
        let dir = PathBuf::from(format!("/tmp/lith-w{name}-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let listener = UnixListener::bind(dir.join("wayland-0")).unwrap();
        std::env::remove_var("DISPLAY");
        std::env::set_var("WAYLAND_DISPLAY", dir.join("wayland-0"));
        std::env::set_var("LITH_LINUX_DISPLAY", "wayland");
        let log = Arc::new(Mutex::new(Log { objects: HashMap::from([(1, "wl_display")]), ..Default::default() }));
        let (shared, (tell, connected)) = (log.clone(), std::sync::mpsc::channel());
        std::thread::spawn(move || {
            let (sock, _) = listener.accept().unwrap();
            let out = Arc::new(Mutex::new(sock.try_clone().unwrap()));
            tell.send(out.clone()).unwrap();
            serve(sock, &out, &shared, &globals, seat);
        });
        Fake { sock: None, connected, log, dir }
    }
    fn open(&mut self, w: i32, h: i32) -> Window {
        self.open_with(w, h, false)
    }
    fn open_with(&mut self, w: i32, h: i32, custom_title_bar: bool) -> Window {
        let window = Window::open_with(w, h, 0xff00_00ff, custom_title_bar).expect("Wayland window");
        self.sock = Some(self.connected.recv().unwrap());
        window
    }
    fn send(&self, object: u32, opcode: u32, args: &[u32]) {
        send(self.sock.as_ref().unwrap(), object, opcode, args);
    }
    /// The object of `interface` made `nth`.
    fn id(&self, interface: &str, nth: usize) -> u32 {
        until(interface, || {
            let log = self.log.lock().unwrap();
            let mut ids: Vec<u32> = log.objects.iter().filter(|o| *o.1 == interface).map(|o| *o.0).collect();
            ids.sort_unstable();
            ids.get(nth).copied()
        })
    }
    fn requests(&self, interface: &str, opcode: u32) -> Vec<Vec<u32>> {
        let log = self.log.lock().unwrap();
        log.requests.iter().filter(|r| r.0 == interface && r.2 == opcode).map(|r| r.3.clone()).collect()
    }
    /// The `n`th request of a kind, once it has arrived.
    fn request(&self, interface: &str, opcode: u32, n: usize) -> Vec<u32> {
        until(&format!("request {opcode} of {interface}"), || self.requests(interface, opcode).get(n).cloned())
    }
    /// The content, the bar above it and the clear frame behind it.
    fn surfaces(&self) -> [u32; 3] {
        [self.request("xdg_wm_base", 2, 0)[1], self.request("wl_subcompositor", 1, 0)[1], self.request("wl_subcompositor", 1, 1)[1]]
    }
    fn configure(&self, w: u32, h: u32, states: &[u32]) {
        let mut args = vec![w, h, 4 * states.len() as u32];
        args.extend(states);
        self.send(self.id("xdg_toplevel", 0), 0, &args);
        self.send(self.id("xdg_surface", 0), 0, &[2]);
    }
    /// The pointer goes to a point of a surface and presses `button` there.
    fn press(&self, surface: u32, x: i32, y: i32, button: u32, time: u32) {
        let pointer = self.id("wl_pointer", 0);
        self.send(pointer, 0, &[9, surface, fixed(x), fixed(y)]);
        self.send(pointer, 3, &[10, time, button, 1]);
    }
    fn click(&self, surface: u32, x: i32, y: i32, time: u32) {
        self.press(surface, x, y, 0x110, time);
        let pointer = self.id("wl_pointer", 0);
        self.send(pointer, 3, &[11, time + 10, 0x110, 0]);
        self.send(pointer, 1, &[12, surface]);
    }
}
impl Drop for Fake {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

fn serve(mut sock: UnixStream, out: &Mutex<UnixStream>, log: &Mutex<Log>, globals: &[(&'static str, u32)], seat: u32) {
    let word = |b: &[u8], at: usize| u32::from_ne_bytes(b[at..at + 4].try_into().unwrap());
    let (mut head, mut content, mut attached, mut configured) = ([0; 8], 0, HashMap::new(), false);
    while sock.read_exact(&mut head).is_ok() {
        let (object, second) = (word(&head, 0), word(&head, 4));
        let (mut body, opcode) = (vec![0; (second >> 16) as usize - 8], second & 0xffff);
        sock.read_exact(&mut body).unwrap();
        let args: Vec<u32> = body.as_chunks::<4>().0.iter().map(|c| u32::from_ne_bytes(*c)).collect();
        let mut log = log.lock().unwrap();
        let interface = log.objects.get(&object).copied().unwrap_or("");
        log.requests.push((interface, object, opcode, args.clone()));
        let child = match (interface, opcode) {
            ("wl_compositor", 0) => "wl_surface",
            ("wl_shm", 0) => "wl_shm_pool",
            ("wl_shm_pool", 0) => "wl_buffer",
            ("wl_subcompositor", 1) => "wl_subsurface",
            ("xdg_wm_base", 2) => "xdg_surface",
            ("xdg_surface", 1) => "xdg_toplevel",
            ("xdg_wm_base", 1) => "xdg_positioner",
            ("xdg_surface", 2) => "xdg_popup",
            ("wl_seat", 0) => "wl_pointer",
            ("wl_seat", 2) => "wl_touch",
            ("wp_viewporter", 1) => "wp_viewport",
            ("wp_fractional_scale_manager_v1", 1) => "wp_fractional_scale_v1",
            ("zxdg_decoration_manager_v1", 1) => "zxdg_toplevel_decoration_v1",
            _ => "",
        };
        if !child.is_empty() {
            log.objects.insert(args[0], child);
        }
        match (interface, opcode) {
            ("wl_display", 0) => send(out, args[0], 0, &[0]),
            ("wl_display", 1) => {
                log.objects.insert(args[0], "wl_registry");
                for (name, (interface, version)) in globals.iter().enumerate() {
                    let mut text = interface.as_bytes().to_vec();
                    text.resize(interface.len() / 4 * 4 + 4, 0);
                    let mut event = vec![name as u32, interface.len() as u32 + 1];
                    event.extend(text.as_chunks::<4>().0.iter().map(|c| u32::from_ne_bytes(*c)));
                    event.push(*version);
                    send(out, args[0], 0, &event);
                }
            }
            ("wl_registry", 0) => {
                let (interface, id) = (globals[args[0] as usize].0, word(&body, body.len() - 4));
                log.objects.insert(id, interface);
                if interface == "wl_seat" {
                    send(out, id, 0, &[seat]);
                }
            }
            ("xdg_surface", 1) => content = object,
            ("wl_surface", 1) => { attached.insert(object, args[0]); }
            ("wl_surface", 6) => {
                if let Some(buffer) = attached.remove(&object).filter(|b| *b != 0) {
                    send(out, buffer, 0, &[]);
                }
                // The first commit of the toplevel asks for its first configure.
                let toplevel = log.requests.iter().any(|r| r.0 == "xdg_wm_base" && r.2 == 2 && r.3[1] == object);
                if toplevel && !configured {
                    configured = true;
                    let role = |name: &str| log.objects.iter().find(|o| *o.1 == name).map(|o| *o.0).unwrap();
                    send(out, role("xdg_toplevel"), 0, &[0, 0, 0]);
                    send(out, content, 0, &[1]);
                }
            }
            _ => {}
        }
    }
}

const BTN_LEFT: u32 = 0x110;

#[test]
#[ignore = "NOT RUN: no libwayland-client.so.0 on the gate hosts: cargo test -p lapis-host --test linux_wayland_window -- --ignored --test-threads=1"]
fn a_finger_is_a_direct_pointer() {
    let mut server = Fake::start("t", WINDOW.to_vec(), TOUCH);
    let window = server.open(296, 200);
    let (touch, surface) = (server.id("wl_touch", 0), server.request("xdg_wm_base", 2, 0)[1]);
    server.send(touch, 0, &[1, 100, surface, 7, fixed(10), fixed(20)]);
    server.send(touch, 2, &[110, 7, fixed(30), fixed(40)]);
    server.send(touch, 0, &[2, 120, surface, 9, fixed(50), fixed(60)]);
    server.send(touch, 1, &[3, 130, 7]);
    server.send(touch, 4, &[]);
    let mut seen = Vec::new();
    until("the cancelled finger", || {
        seen.extend(drain_inputs().into_iter().filter_map(|i| i.pointer).map(|p| (u32::from(p.phase), p.pointer_id, p.x_pt, p.y_pt, p.device)));
        (seen.last()?.0 == lapis_host::IN_CANCEL).then_some(())
    });
    use lapis_host::{IN_CANCEL, IN_DOWN, IN_MOVE, IN_UP};
    let direct = lapis_host::input::DEVICE_DIRECT;
    assert_eq!(seen, [
        (IN_DOWN, 16, 10., 20., direct), (IN_MOVE, 16, 30., 40., direct), (IN_DOWN, 17, 50., 60., direct),
        (IN_UP, 16, 30., 40., direct), (IN_CANCEL, 17, 50., 60., direct),
    ]);
    window.close();
}

/// The title the bar last rasterized and the width it had for it.
static TITLE: Mutex<(String, usize)> = Mutex::new((String::new(), 0));
fn title_label(text: &str, w: usize, h: usize, _: f64) -> Vec<u8> {
    *TITLE.lock().unwrap() = (text.to_owned(), w);
    vec![0; w * h]
}

fn negative(v: i32) -> u32 {
    (-v) as u32
}

#[test]
#[ignore = "NOT RUN: no libwayland-client.so.0 on the gate hosts: cargo test -p lapis-host --test linux_wayland_window -- --ignored --test-threads=1"]
fn a_window_nobody_decorates_has_a_title_bar_of_its_own() {
    let mut server = Fake::start("b", [WINDOW.to_vec(), SUBSURFACES.to_vec()].concat(), POINTER);
    let session = Arc::new(lapis_host::session::WindowHostEndpoint::default());
    // An app that may refuse: it is asked, and nothing closes by itself.
    session.install_close(Some(Arc::new(|| {})), || panic!("closed without asking"));
    // The window's inputs go to its session, so this thread reads them from there.
    let _scope = lapis_host::session::enter(session.clone());
    let window = server.open(296, 200);
    let [content, bar, frame] = server.surfaces();
    // The window is its content and the 30 points above it; the content keeps its size.
    assert_eq!(server.request("xdg_surface", 3, 0), [0, negative(30), 296, 230]);
    assert_eq!(server.requests("wl_subsurface", 1), [[0, negative(30)], [negative(8), negative(38)]]);
    assert_eq!(server.request("wl_subsurface", 3, 0), [content]);
    assert_eq!(window.device_size(), Some((296, 200)));
    window.set_title_label(title_label);
    window.set_title("Hello");
    until("the title", || (*TITLE.lock().unwrap() == ("Hello".to_owned(), 200)).then_some(()));

    // The title: a press moves, a second one soon after maximizes.
    server.click(bar, 100, 15, 1000);
    server.request("xdg_toplevel", 5, 0);
    server.click(bar, 100, 15, 1200);
    server.request("xdg_toplevel", 9, 0);
    server.configure(800, 600, &[1, 4]);
    until("the maximized content", || (window.device_size() == Some((800, 570))).then_some(()));
    assert_eq!(server.request("xdg_surface", 3, 1), [0, negative(30), 800, 600]);
    // The middle button gives the size from before, which a configure without one leaves to the window.
    server.click(bar, 800 - 48, 15, 2000);
    server.request("xdg_toplevel", 10, 0);
    server.configure(0, 0, &[4]);
    until("the restored content", || (window.device_size() == Some((296, 200))).then_some(()));
    assert_eq!(server.request("xdg_surface", 3, 2), [0, negative(30), 296, 230]);

    server.click(bar, 296 - 80, 15, 3000);
    server.request("xdg_toplevel", 13, 0);
    server.press(bar, 50, 7, 0x111, 3500);
    assert_eq!(server.request("xdg_toplevel", 4, 0)[2..], [50, 7]);
    // The rim: its top left corner (8 = right, 5 = top left).
    server.press(frame, 2, 2, BTN_LEFT, 4000);
    assert_eq!(server.request("xdg_toplevel", 6, 0)[2], 5);

    // Fullscreen has no bar.
    server.configure(640, 480, &[2, 4]);
    until("the whole screen", || (window.device_size() == Some((640, 480))).then_some(()));
    assert_eq!(server.request("xdg_surface", 3, 3), [0, 0, 640, 480]);
    server.configure(0, 0, &[4]);
    until("the content again", || (window.device_size() == Some((296, 200))).then_some(()));

    assert!(!session.close_requested());
    server.click(bar, 296 - 16, 15, 5000);
    until("the request to close", || session.close_requested().then_some(()));
    window.close();
}

/// An app that opens with customTitleBar has the whole window from the first commit: no desktop bar is ever shown, the rim still
/// resizes, the app's own pointer moves it, and set_state / resize control xdg_toplevel and publish window_state.
#[test]
#[ignore = "NOT RUN: no libwayland-client.so.0 on the gate hosts: cargo test -p lapis-host --test linux_wayland_window -- --ignored --test-threads=1"]
fn an_app_may_draw_the_title_bar() {
    use lapis_host::linux::TitleBar;
    let mut server = Fake::start("a", [WINDOW.to_vec(), SUBSURFACES.to_vec()].concat(), POINTER);
    let session = Arc::new(lapis_host::session::WindowHostEndpoint::default());
    let _scope = lapis_host::session::enter(session.clone());
    let window = server.open_with(296, 200, true);
    let [content, bar, frame] = server.surfaces();
    assert_eq!(server.request("xdg_surface", 3, 0), [0, 0, 296, 200]);
    assert_eq!(server.requests("wl_subsurface", 1), [[0, negative(30)], [negative(8), negative(8)]]);
    assert_eq!(window.device_size(), Some((296, 200)));
    // The bar never shows a buffer.
    until("the bar to stay hidden", || {
        let log = server.log.lock().unwrap();
        log.requests.iter().rfind(|r| (r.1, r.2) == (bar, 1)).is_some_and(|r| r.3[0] == 0).then_some(())
    });

    // The press is the app's; the window moves with its serial, and the app's button is let go.
    server.press(content, 100, 10, BTN_LEFT, 1000);
    let mut seen = Vec::new();
    let mut heard = |phase| until(&format!("pointer phase {phase}"), || {
        seen.extend(drain_inputs().into_iter().map(|i| i.kind));
        seen.contains(&phase).then_some(())
    });
    heard(lapis_host::IN_DOWN);
    assert!(server.requests("xdg_toplevel", 5).is_empty());
    assert!(window.title_bar(TitleBar::Move));
    assert_eq!(server.request("xdg_toplevel", 5, 0)[1], 10);
    heard(lapis_host::IN_CANCEL);
    assert!(window.title_bar(TitleBar::Menu));
    assert_eq!(server.request("xdg_toplevel", 4, 0)[2..], [100, 10]);

    assert!(window.set_state(1));
    server.request("xdg_toplevel", 9, 0);
    server.configure(800, 600, &[1, 4]);
    until("maximized window and state", || {
        (window.device_size() == Some((800, 600)) && session.metrics().is_some_and(|m| m.window_state == 1)).then_some(())
    });
    assert_eq!(server.request("xdg_surface", 3, 1), [0, 0, 800, 600]);

    assert!(window.set_state(3));
    server.request("xdg_toplevel", 11, 0);
    server.configure(1280, 720, &[1, 2, 4]);
    until("fullscreen window and state", || {
        (window.device_size() == Some((1280, 720)) && session.metrics().is_some_and(|m| m.window_state == 3)).then_some(())
    });

    assert!(window.set_state(0));
    server.request("xdg_toplevel", 12, 0);
    server.request("xdg_toplevel", 10, 0);
    server.configure(0, 0, &[4]);
    until("the size from before", || {
        (window.device_size() == Some((296, 200)) && session.metrics().is_some_and(|m| m.window_state == 0)).then_some(())
    });
    assert!(window.set_state(2));
    server.request("xdg_toplevel", 13, 0);

    // The bottom right corner of a frame without a bar.
    server.press(frame, 296 + 10, 200 + 10, BTN_LEFT, 2000);
    assert_eq!(server.request("xdg_toplevel", 6, 0)[2], 10);

    // Programmatic resize updates content, window geometry and metrics.
    assert!(window.resize(420, 310));
    until("resized content", || {
        (window.device_size() == Some((420, 310)) && session.metrics().is_some_and(|m| (m.width, m.height) == (420., 310.))).then_some(())
    });

    window.close();
    assert!(!window.title_bar(TitleBar::Move));
    assert!(!window.set_state(1));
    assert!(!window.resize(100, 100));
}

/// A compositor that decorates is asked for client-side mode before the first commit, so the desktop's bar is never seen.
#[test]
#[ignore = "NOT RUN: no libwayland-client.so.0 on the gate hosts: cargo test -p lapis-host --test linux_wayland_window -- --ignored --test-threads=1"]
fn an_app_may_draw_the_title_bar_where_the_compositor_does() {
    let mut server = Fake::start("d", [WINDOW.to_vec(), SUBSURFACES.to_vec(), vec![("zxdg_decoration_manager_v1", 1)]].concat(), POINTER);
    let session = Arc::new(lapis_host::session::WindowHostEndpoint::default());
    let _scope = lapis_host::session::enter(session.clone());
    let window = server.open_with(296, 200, true);
    assert_eq!(server.requests("zxdg_toplevel_decoration_v1", 1), [[1]], "client-side from the start, never server-side");
    assert_eq!(server.request("xdg_surface", 3, 0), [0, 0, 296, 200]);
    let content = server.surfaces()[0];
    let log = server.log.lock().unwrap();
    let mode_at = log.requests.iter().position(|r| (r.0, r.2) == ("zxdg_toplevel_decoration_v1", 1)).unwrap();
    let first_commit = log.requests.iter().position(|r| (r.1, r.2) == (content, 6)).unwrap();
    assert!(mode_at < first_commit, "client-side mode precedes the initial commit");
    drop(log);
    let frame = server.surfaces()[2];
    server.press(frame, 2, 2, BTN_LEFT, 1000);
    assert_eq!(server.request("xdg_toplevel", 6, 0)[2], 5);
    assert_eq!(window.device_size(), Some((296, 200)));
    window.close();
}

/// The bar's new size, the window geometry and the acknowledgement all go with the content's picture of that size: with an
/// old picture they would show a bar that is wider or narrower than its window.
#[test]
#[ignore = "NOT RUN: no libwayland-client.so.0 on the gate hosts: cargo test -p lapis-host --test linux_wayland_window -- --ignored --test-threads=1"]
fn the_title_bar_changes_its_size_with_the_content() {
    let mut server = Fake::start("s", [WINDOW.to_vec(), SUBSURFACES.to_vec()].concat(), POINTER);
    let session = Arc::new(lapis_host::session::WindowHostEndpoint::default());
    let _scope = lapis_host::session::enter(session.clone());
    let window = server.open(296, 200);
    let content = server.surfaces()[0];
    let draw = |seq: u64, (w, h): (i32, i32)| {
        session.set_scene(lapis_host::size_sync::Scene { seq, width: w.into(), height: h.into(), scale: 1. });
        until("a free buffer", || window.present(&vec![0xff00_00ff; (w * h) as usize], w, h).then_some(()));
        session.size_drawn(seq);
    };
    // The nth picture is on screen: its frame callback.
    let shown = |n: usize| server.send(server.request("wl_surface", 3, n)[0], 0, &[0]);
    let first = until("the first size", || session.metrics()).seq;
    draw(first, (296, 200));
    shown(0);
    // Two from the start, then the bar and the frame are on their own again.
    server.request("wl_subsurface", 5, 3);

    server.configure(500, 330, &[4]);
    let second = until("the new size", || session.metrics().filter(|m| m.width == 500.)).seq;
    until("the wish for its picture", || session.awaited_size());
    server.request("wl_subsurface", 4, 3);
    draw(first, (296, 200));
    shown(1);
    draw(second, (500, 300));
    server.request("wl_surface", 3, 2);
    shown(2);
    server.request("wl_subsurface", 5, 5);

    let log = server.log.lock().unwrap();
    let all = |of: &dyn Fn(&(&'static str, u32, u32, Vec<u32>)) -> bool| {
        log.requests.iter().enumerate().filter(|(_, r)| of(r)).map(|(at, _)| at).collect::<Vec<_>>()
    };
    let commits = all(&|r| (r.1, r.2) == (content, 6));
    let [.., old, new] = commits[..] else { panic!("two pictures: {commits:?}") };
    let (geometry, ack) = (all(&|r| (r.0, r.2) == ("xdg_surface", 3)), all(&|r| (r.0, r.2) == ("xdg_surface", 4)));
    assert_eq!((geometry.len(), ack.len()), (2, 2));
    assert!(old < geometry[1] && geometry[1] < ack[1] && ack[1] < new, "{old} {geometry:?} {ack:?} {new}");
    let (together, alone) = (all(&|r| (r.0, r.2) == ("wl_subsurface", 4)), all(&|r| (r.0, r.2) == ("wl_subsurface", 5)));
    assert!(together[2] < old && new < alone[4], "{together:?} {old} {new} {alone:?}");
    drop(log);
    window.close();
}

#[test]
#[ignore = "NOT RUN: no libwayland-client.so.0 on the gate hosts: cargo test -p lapis-host --test linux_wayland_window -- --ignored --test-threads=1"]
fn the_title_bar_answers_a_finger() {
    let mut server = Fake::start("f", [WINDOW.to_vec(), SUBSURFACES.to_vec()].concat(), TOUCH);
    let session = Arc::new(lapis_host::session::WindowHostEndpoint::default());
    // An app that may refuse: it is asked, and nothing closes by itself.
    session.install_close(Some(Arc::new(|| {})), || panic!("closed without asking"));
    // The window's inputs go to its session, so this thread reads them from there.
    let _scope = lapis_host::session::enter(session.clone());
    let window = server.open(296, 200);
    let [_, bar, frame] = server.surfaces();
    let touch = server.id("wl_touch", 0);
    server.send(touch, 0, &[1, 100, bar, 1, fixed(100), fixed(15)]);
    server.send(touch, 1, &[2, 110, 1]);
    server.request("xdg_toplevel", 5, 0);
    server.send(touch, 0, &[3, 1000, frame, 2, fixed(2), fixed(100)]);
    server.send(touch, 1, &[4, 1010, 2]);
    assert_eq!(server.request("xdg_toplevel", 6, 0)[2], 4, "the left edge");
    // A finger that leaves the button before it lifts does nothing.
    server.send(touch, 0, &[5, 2000, bar, 3, fixed(296 - 16), fixed(15)]);
    server.send(touch, 2, &[2010, 3, fixed(100), fixed(15)]);
    server.send(touch, 1, &[6, 2020, 3]);
    server.send(touch, 0, &[7, 3000, bar, 4, fixed(296 - 48), fixed(15)]);
    server.send(touch, 1, &[8, 3010, 4]);
    server.request("xdg_toplevel", 9, 0);
    assert!(!session.close_requested());
    server.send(touch, 0, &[9, 4000, bar, 5, fixed(296 - 16), fixed(15)]);
    server.send(touch, 1, &[10, 4010, 5]);
    until("the request to close", || session.close_requested().then_some(()));
    assert!(drain_inputs().iter().all(|i| i.pointer.is_none()), "the bar's fingers are not the app's");
    window.close();
}

#[test]
#[ignore = "NOT RUN: no libwayland-client.so.0 on the gate hosts: cargo test -p lapis-host --test linux_wayland_window -- --ignored --test-threads=1"]
fn the_title_bar_is_sharp_at_a_fractional_scale() {
    let globals = [WINDOW.to_vec(), SUBSURFACES.to_vec(), vec![("wp_fractional_scale_manager_v1", 1)]].concat();
    let mut server = Fake::start("s", globals, POINTER);
    let window = server.open(296, 200);
    let [_, bar, _] = server.surfaces();
    server.send(server.id("wp_fractional_scale_v1", 0), 0, &[180]);
    until("the content's pixels", || (window.device_size() == Some((444, 300))).then_some(()));
    // create_buffer(id, offset, width, height, ...)
    until("the bar's pixels", || server.requests("wl_shm_pool", 0).iter().any(|a| a[2..4] == [444, 45]).then_some(()));
    let viewport = server.requests("wp_viewporter", 1).iter().find(|a| a[1] == bar).unwrap()[0];
    let log = server.log.lock().unwrap();
    let sizes: Vec<_> = log.requests.iter().filter(|r| r.1 == viewport && r.2 == 2).map(|r| r.3.clone()).collect();
    assert_eq!(sizes.last().unwrap(), &[296, 30]);
    drop(log);
    window.close();
}

/// A menu of one row, once the compositor has been asked for its popup.
fn open_menu(server: &Fake, window: &Window, n: u32) {
    let strings = ["One", "", ""].map(String::from).into();
    let menu = lapis_host::menu::Menu::decode(&lapis_host::session::current(), n, [4., 4.], &[-1., 0.], strings).unwrap();
    assert!(window.popup_menu(menu, |_, w, h, _| vec![0; w * h]));
    server.request("xdg_surface", 2, n as usize - 1);
}
/// The compositor dismisses the `n`th popup.
fn close_menu(server: &Fake, n: usize) {
    server.send(server.id("xdg_popup", n), 1, &[]);
    server.request("xdg_popup", 0, n);
}

#[test]
#[ignore = "NOT RUN: no libwayland-client.so.0 on the gate hosts: cargo test -p lapis-host --test linux_wayland_window -- --ignored --test-threads=1"]
fn the_title_bar_leaves_the_app_and_its_menus_their_events() {
    let mut server = Fake::start("m", [WINDOW.to_vec(), SUBSURFACES.to_vec()].concat(), POINTER);
    let session = Arc::new(lapis_host::session::WindowHostEndpoint::default());
    session.install_close(Some(Arc::new(|| {})), || panic!("closed without asking"));
    // The window's inputs go to its session, so this thread reads them from there.
    let _scope = lapis_host::session::enter(session.clone());
    let window = server.open(296, 200);
    let [content, bar, _] = server.surfaces();
    let pointer = server.id("wl_pointer", 0);
    let enter = |serial: u32, surface: u32, x: i32| server.send(pointer, 0, &[serial, surface, fixed(x), fixed(15)]);
    let leave = |surface: u32| server.send(pointer, 1, &[20, surface]);
    let button = |serial: u32, time: u32, down: u32| server.send(pointer, 3, &[serial, time, BTN_LEFT, down]);
    // What the app has been sent since the last look, up to a press on it.
    let until_pressed = || {
        let mut seen = Vec::new();
        until("the app's press", || {
            seen.extend(drain_inputs().into_iter().map(|i| i.kind));
            seen.contains(&lapis_host::IN_DOWN).then_some(())
        });
        seen
    };

    // The menu's grab names the last press, not the pointer's arrival on the bar.
    server.press(content, 100, 100, BTN_LEFT, 100);
    until_pressed();
    leave(content);
    enter(77, bar, 100);
    open_menu(&server, &window, 1);
    assert_eq!(server.request("xdg_popup", 1, 0)[1], 10);
    // The pointer goes from the bar to the content under the open menu.
    leave(bar);
    enter(78, content, 100);
    close_menu(&server, 0);
    button(11, 1000, 1);
    until_pressed();
    button(12, 1010, 0);

    // And from the content to the bar under one: the press there is the bar's.
    open_menu(&server, &window, 2);
    leave(content);
    enter(79, bar, 100);
    close_menu(&server, 1);
    button(13, 2000, 1);
    server.request("xdg_toplevel", 5, 0);
    button(14, 2010, 0);

    // A wheel over the bar scrolls nothing, however it is told.
    drain_inputs();
    server.send(pointer, 8, &[0, 1]);
    server.send(pointer, 4, &[3000, 0, fixed(10)]);
    server.send(pointer, 5, &[]);
    server.send(pointer, 8, &[0, 1]);
    server.send(pointer, 5, &[]);
    server.send(pointer, 7, &[3010, 0]);
    server.send(pointer, 5, &[]);
    leave(bar);
    enter(80, content, 100);
    button(15, 3100, 1);
    let seen = until_pressed();
    assert!(!seen.contains(&lapis_host::IN_WHEEL), "{seen:?}");
    button(16, 3110, 0);

    // A button let go outside the window does nothing.
    leave(content);
    enter(81, bar, 296 - 16);
    button(17, 4000, 1);
    server.send(pointer, 2, &[4010, fixed(400), fixed(15)]);
    button(18, 4020, 0);
    server.send(pointer, 2, &[4030, fixed(100), fixed(15)]);
    button(19, 4040, 1);
    server.request("xdg_toplevel", 5, 1);
    assert!(!session.close_requested());
    window.close();
}

#[test]
#[ignore = "NOT RUN: no libwayland-client.so.0 on the gate hosts: cargo test -p lapis-host --test linux_wayland_window -- --ignored --test-threads=1"]
fn a_cancelled_finger_of_the_bar_is_forgotten() {
    let mut server = Fake::start("c", [WINDOW.to_vec(), SUBSURFACES.to_vec()].concat(), TOUCH);
    let window = server.open(296, 200);
    let [content, bar, _] = server.surfaces();
    let touch = server.id("wl_touch", 0);
    server.send(touch, 0, &[1, 100, bar, 1, fixed(296 - 16), fixed(15)]);
    server.send(touch, 4, &[]);
    // The next finger has the same number.
    server.send(touch, 0, &[2, 200, content, 1, fixed(10), fixed(20)]);
    server.send(touch, 2, &[210, 1, fixed(30), fixed(40)]);
    server.send(touch, 1, &[3, 220, 1]);
    let mut seen = Vec::new();
    until("the finger's up", || {
        seen.extend(drain_inputs().into_iter().filter_map(|i| i.pointer).map(|p| u32::from(p.phase)));
        seen.contains(&lapis_host::IN_UP).then_some(())
    });
    assert_eq!(seen, [lapis_host::IN_DOWN, lapis_host::IN_MOVE, lapis_host::IN_UP]);
    window.close();
}

#[test]
#[ignore = "NOT RUN: no libwayland-client.so.0 on the gate hosts: cargo test -p lapis-host --test linux_wayland_window -- --ignored --test-threads=1"]
fn a_compositor_without_viewporter_gets_no_title_bar() {
    let server_err = Fake::start("vr", [WINDOW.to_vec(), vec![("wl_subcompositor", 1)]].concat(), POINTER);
    assert_eq!(Window::open_with(296, 200, 0xff00_00ff, true).err(), Some(lapis_host::linux::ERR_UNSUPPORTED_TITLE_BAR));
    drop(server_err);
    let mut server = Fake::start("v", [WINDOW.to_vec(), vec![("wl_subcompositor", 1)]].concat(), POINTER);
    let window = server.open(296, 200);
    server.request("xdg_surface", 4, 0);
    assert!(server.requests("wl_subcompositor", 1).is_empty());
    assert!(server.requests("xdg_surface", 3).is_empty());
    window.close();
}

#[test]
#[ignore = "NOT RUN: no libwayland-client.so.0 on the gate hosts: cargo test -p lapis-host --test linux_wayland_window -- --ignored --test-threads=1"]
fn a_compositor_that_decorates_is_asked_for_nothing_more() {
    use lapis_host::linux::TitleBar;
    let globals = [WINDOW.to_vec(), SUBSURFACES.to_vec(), vec![("zxdg_decoration_manager_v1", 1)]].concat();
    let mut server = Fake::start("d", globals, POINTER);
    let window = server.open(296, 200);
    assert!(!window.title_bar(TitleBar::Move));
    server.request("xdg_surface", 4, 0);
    assert_eq!(window.device_size(), Some((296, 200)));
    server.configure(400, 300, &[1, 4]);
    until("the size as configured", || (window.device_size() == Some((400, 300))).then_some(()));
    server.request("xdg_surface", 4, 1);
    server.configure(0, 0, &[4]);
    until("restored floating size", || (window.device_size() == Some((296, 200))).then_some(()));
    assert!(window.resize(340, 220));
    until("resized floating window", || (window.device_size() == Some((340, 220))).then_some(()));
    let log = server.log.lock().unwrap();
    assert!(!log.objects.values().any(|i| *i == "wl_subcompositor" || *i == "wl_subsurface"));
    assert!(log.requests.iter().all(|r| !(r.0 == "xdg_surface" && r.2 == 3)), "no window geometry");
    drop(log);
    window.close();
}
