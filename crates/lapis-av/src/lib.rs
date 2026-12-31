//! The player thread owns Pulse. The handle retains the last picture even if decoding fails.
#![cfg(target_os = "linux")]
#![forbid(unsafe_code)]
mod input;
mod player;

use input::{Client, Pipe};
use lith::Scope;
use parking_lot::Mutex;
use std::{panic::AssertUnwindSafe, sync::{Arc, atomic::{AtomicI32, Ordering}}};
use tokio::sync::{mpsc, oneshot, watch};
use tokio_util::sync::CancellationToken;

lith::native_module!(name = "av", owner = "@lapisui/audio");
lith::manifest!(r#"{"k":"link","m":"lith:native:av","os":"linux","shared":"liblapis_av.so","build":"node crates/lapis-av/native/build.mjs"}"#);

const CLOSED: &str = "HARDWARE_UNAVAILABLE:player closed";
struct Snapshot {
    state: String, track: u32, position: f64, duration: i64, buffered: f64,
    protocol: Arc<AtomicI32>, slot: Option<Arc<player::Slot>>, width: i32, height: i32,
}
impl Default for Snapshot {
    fn default() -> Self {
        Self { state: "opening".into(), track: 0, position: 0., duration: -1, buffered: 0.,
            protocol: Arc::new(AtomicI32::new(-1)), slot: None, width: 0, height: 0 }
    }
}
enum Action { Play(Option<Pipe>), Pause, Seek(i64), Rate(f64), Volume(f32), Next(String, Vec<String>) }
struct Command { action: Action, reply: oneshot::Sender<String> }
struct Stream { generation: u32, data: mpsc::Sender<Option<Vec<u8>>>, pending: Option<Pipe> }
struct Control {
    commands: std::sync::mpsc::Sender<Command>,
    stop: CancellationToken,
    stream: Mutex<Stream>,
    view: Arc<Mutex<Snapshot>>,
    events: watch::Receiver<u32>,
}
impl Drop for Control { fn drop(&mut self) { self.stop.cancel(); } }

#[lith::class]
#[repr(C)]
#[derive(Clone)]
pub struct Av { inner: Arc<Control> }
impl lith::ValueCodec for Av {
    fn encode<'h>(self, scope: &Scope<'h>) -> lith::Result<lith::Managed<'h, lith::Any>> {
        Ok(self.into_managed(scope)?.erase())
    }
    fn decode(value: lith::Managed<'_, lith::Any>) -> lith::Result<Self> {
        let scope = value.decode_scope();
        value.downcast::<Av>()?.with(&scope, |v| v.clone())
    }
}
#[lith::methods]
impl Av {
    pub async fn start(url: String, fields: Vec<String>, video: bool, muted: bool) -> Av {
        let (commands, rx) = std::sync::mpsc::channel::<Command>();
        let (data, pipe) = mpsc::channel(4);
        let (notify, events) = watch::channel(0);
        let stop = CancellationToken::new();
        let view = Arc::new(Mutex::new(Snapshot::default()));
        let client = Client { rt: tokio::runtime::Handle::current(), stop: stop.clone(), http: Default::default() };
        let stream = Mutex::new(Stream { generation: 0, data, pending: None });
        let inner = Arc::new(Control { commands, stream, stop, view: view.clone(), events });
        let worker = std::thread::Builder::new().name("lapis-av".into()).spawn(move || {
            // A non-seekable replay opens a new decoder. Keep its play replies until
            // the new track or its terminal error has been published.
            let mut replay = Vec::<oneshot::Sender<String>>::new();
            let result = std::panic::catch_unwind(AssertUnwindSafe(|| -> Result<(), String> {
                let mut player = player::Player::open(client.clone(), url, fields, video, muted, pipe)?;
                let publish = |p: &player::Player| {
                    let mut v = view.lock();
                    if p.publish(&mut v) { notify.send_modify(|n| *n = n.wrapping_add(1)); }
                };
                publish(&player);
                while !client.stop.is_cancelled() {
                    let wait = player.tick()?;
                    publish(&player);
                    if !player.reopening() {
                        for reply in replay.drain(..) { let _ = reply.send(String::new()); }
                    }
                    match rx.recv_timeout(wait) {
                        Ok(cmd) => {
                            if let Action::Next(url, fields) = cmd.action {
                                player.prepare(url, fields, cmd.reply);
                                continue;
                            }
                            let play = matches!(cmd.action, Action::Play(_));
                            let result = player.command(cmd.action);
                            if let Err(e) = &result {
                                if e.starts_with("INTERNAL:") {
                                    let _ = cmd.reply.send(e.clone());
                                    return Err(e.clone());
                                }
                            }
                            publish(&player);
                            if play && result.is_ok() && player.reopening() { replay.push(cmd.reply); }
                            else { let _ = cmd.reply.send(result.err().unwrap_or_default()); }
                        }
                        Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => break,
                        _ => (),
                    }
                }
                Ok(())
            })).unwrap_or_else(|_| Err("INTERNAL:playback thread panicked".into()));
            if let Err(e) = result {
                view.lock().state = e;
                notify.send_modify(|n| *n = n.wrapping_add(1));
            }
        });
        if worker.is_err() { inner.view.lock().state = "INTERNAL:cannot start decoder".into(); }
        Av { inner }
    }
    pub fn reset_source(&self) -> u32 {
        let mut stream = self.inner.stream.lock();
        let (data, pipe) = mpsc::channel(4);
        *stream = Stream { generation: stream.generation.wrapping_add(1), data, pending: Some(pipe) };
        stream.generation
    }
    pub async fn push(av: Av, generation: u32, bytes: Vec<u8>, failed: bool) -> bool {
        let data = {
            let stream = av.inner.stream.lock();
            if generation != stream.generation { return false; }
            stream.data.clone()
        };
        data.send((!failed).then_some(bytes)).await.is_ok()
    }
    pub async fn command(av: Av, name: String, value: f64, url: String, fields: Vec<String>) -> String {
        let c = &av.inner;
        if c.stop.is_cancelled() { return CLOSED.into(); }
        let action = match name.as_str() {
            "play" => Action::Play(c.stream.lock().pending.take()), "pause" => Action::Pause,
            "seek" => Action::Seek((value * 1e6).round() as i64),
            "rate" => Action::Rate(value), "volume" => Action::Volume(value as f32),
            "next" => Action::Next(url, fields),
            _ => return "UNSUPPORTED_OPTION:unknown command".into(),
        };
        let (reply, rx) = oneshot::channel();
        let _ = c.commands.send(Command { action, reply });
        rx.await.unwrap_or_else(|_| {
            let state = av.state();
            if state.contains(':') { state } else { CLOSED.into() }
        })
    }
    pub fn state(&self) -> String { self.inner.view.lock().state.clone() }
    pub fn snapshot(&self) -> Vec<f64> {
        let v = self.inner.view.lock();
        vec![v.position / 1e6, v.duration as f64 / 1e6, v.buffered / 1e6, v.track.into(),
            v.protocol.load(Ordering::Acquire).into(), v.slot.as_ref().map_or(0, |s| s.0).into(), v.width.into(), v.height.into()]
    }
    pub fn revision(&self) -> u32 { *self.inner.events.borrow() }
    pub async fn changed(av: Av, revision: u32) -> bool {
        let mut events = av.inner.events.clone();
        let changed = events.wait_for(|&n| n != revision).await.is_ok();
        changed
    }
    pub fn cancel(&self) { self.inner.stop.cancel(); }
    pub async fn closed(av: Av) {
        let mut events = av.inner.events.clone();
        while events.changed().await.is_ok() {}
        av.inner.view.lock().slot = None;
    }
}
