//! lith-core's WinRT dispatcher over the fake combase / runtime (`winrt::fake`), driven line by line through two
//! FIFOs by `packages/bindgen-windows/test/loopback.test.mjs` (the golden storage and shell [Win32 COM] modules running
//! through `WinRtTransport`).
//!
//! Requests (one line each, answered by `ret …`; hex `-` is empty):
//!   load <hex table>              → ret ok | ret err <hex message>
//!   call <method> <hex request>   → ret <hex reply>
//!   async <token> <method> <0|1> <hex request> → ret   (later: done <token> <hex reply>)
//!   batch <token> <0|1> <hex program>           → ret   (later: done <token> <hex reply>)
//!   wait <token>                  → ret once that token's `done` line was written
//!   release <handle> <0|1>        → ret
//!   listen <0|1>                  → ret   (event lines: cb <id> <hex args> | drop <id>)
//!   stats                         → ret <handles> <live views> <live HSTRINGs> <live CoTaskMem strings>   (after the STA queue drained)
//!   quit
use lith_core::winrt::{self, fake, fake_com, Sink};
use std::collections::HashSet;
use std::fs::File;
use std::io::{BufRead, BufReader, Write};
use std::sync::atomic::Ordering;
use parking_lot::{Condvar, Mutex};
use std::sync::Arc;

fn hex(b: &[u8]) -> String { if b.is_empty() { "-".into() } else { b.iter().map(|x| format!("{x:02x}")).collect() } }
fn unhex(s: &str) -> Vec<u8> {
    if s == "-" { return Vec::new(); }
    (0..s.len()).step_by(2).map(|i| u8::from_str_radix(&s[i..i + 2], 16).expect("hex")).collect()
}

struct Out {
    file: Mutex<File>,
    done: Mutex<HashSet<String>>,
    cv: Condvar,
}
impl Out {
    fn line(&self, s: &str) {
        let mut f = self.file.lock();
        writeln!(f, "{s}").unwrap();
        f.flush().unwrap();
    }
    fn done(self: &Arc<Self>, token: String) -> Box<dyn FnOnce(Vec<u8>) + Send> {
        let me = self.clone();
        Box::new(move |reply| {
            me.line(&format!("done {token} {}", hex(&reply)));
            me.done.lock().insert(token);
            me.cv.notify_all();
        })
    }
}

struct Lines(Arc<Out>);
impl Sink for Lines {
    fn callback(&self, id: u64, args: Vec<u8>) { self.0.line(&format!("cb {id} {}", hex(&args))); }
    fn dropped(&self, id: u64) { self.0.line(&format!("drop {id}")); }
}

fn main() {
    let a: Vec<String> = std::env::args().collect();
    let input = BufReader::new(File::open(&a[1]).expect("the request FIFO"));
    let out = Arc::new(Out { file: Mutex::new(File::create(&a[2]).expect("the reply FIFO")), done: Mutex::new(HashSet::new()), cv: Condvar::new() });
    let bridge = winrt::install(fake::API);
    let sink: Arc<dyn winrt::Sink> = Arc::new(Lines(out.clone()));
    for line in input.lines() {
        let line = line.expect("a request line");
        let p: Vec<&str> = line.split(' ').collect();
        match p[0] {
            "load" => match winrt::load(&String::from_utf8(unhex(p[1])).expect("UTF-8")) {
                Ok(()) => out.line("ret ok"),
                Err(e) => out.line(&format!("ret err {}", hex(e.as_bytes()))),
            },
            "call" => out.line(&format!("ret {}", hex(&winrt::call(p[1], &unhex(p[2]))))),
            "async" => {
                winrt::call_async(p[2].to_owned(), unhex(p[4]), p[3] == "1", out.done(p[1].to_owned()));
                out.line("ret");
            }
            "batch" => {
                winrt::batch(unhex(p[3]), p[2] == "1", out.done(p[1].to_owned()));
                out.line("ret");
            }
            "wait" => {
                let mut d = out.done.lock();
                while !d.remove(p[1]) {
                    out.cv.wait(&mut d);
                }
                drop(d);
                out.line("ret");
            }
            "release" => {
                winrt::release(p[1].parse().expect("a handle"), p[2] == "1");
                out.line("ret");
            }
            "listen" => {
                match p[1] {
                    "1" => winrt::set_sink(sink.clone()),
                    _ => winrt::clear_sink(&sink),
                }
                out.line("ret");
            }
            "stats" => {
                // drain the STA queue (a release posted there) and the completion threads
                let (tx, rx) = std::sync::mpsc::channel();
                winrt::batch(vec![0], true, Box::new(move |_| { let _ = tx.send(()); }));
                let _ = rx.recv();
                for _ in 0..200 {
                    if fake::LIVE_VIEWS.load(Ordering::SeqCst) == 0 { break; }
                    std::thread::sleep(std::time::Duration::from_millis(5));
                }
                out.line(&format!("ret {} {} {} {}", bridge.handle_count(), fake::LIVE_VIEWS.load(Ordering::SeqCst), fake::LIVE_STRINGS.load(Ordering::SeqCst),
                    fake_com::LIVE_TASKMEM.load(Ordering::SeqCst)));
            }
            "quit" => break,
            other => panic!("winrt_loopback: unknown request {other}"),
        }
    }
}
