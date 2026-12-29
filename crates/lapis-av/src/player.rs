use super::{Action, Client, Snapshot, input::{Pipe, Reader}};
use lapis_host::external::{self, av::{Api, Decoder, Frame, Info, Packet}, pulse::Pulse};
use std::sync::mpsc::{sync_channel, Receiver, SyncSender, TryRecvError};
use tokio::sync::oneshot;
use tokio_util::sync::{CancellationToken, DropGuard};
use std::{collections::VecDeque, sync::{Arc, atomic::{AtomicBool, AtomicI32, Ordering}}, time::{Duration, Instant}};

#[cfg(test)]
mod tests;

const SECOND: f64 = 1_000_000.;
const INVALID: &str = "UNSUPPORTED_OPTION:unsupported playback option";
const NO_DEVICE: &str = "HARDWARE_UNAVAILABLE:no PulseAudio output";
const EMPTY: &str = "INTERNAL:no playable samples";

#[derive(Default)]
struct Audio {
    samples: VecDeque<f32>,
    phase: f64,
    sent: u64,
    heard: f64,
}
impl Audio {
    fn append(&mut self, samples: &[f32], pts: i64, from: i64, duration: i64, hz: u32) {
        // lav normally removes encoder delay and padding. Clip preroll and any remaining tail.
        let frame = |t: i64| {
            let index = t.saturating_sub(pts).max(0) as f64 * hz as f64 / SECOND;
            (index.round() as usize).min(samples.len() / 2) * 2
        };
        let end = if duration < 0 { samples.len() } else { frame(duration) };
        if let Some(slice) = samples.get(frame(from)..end) { self.samples.extend(slice); }
    }
    fn render(&self, step: f64, volume: f32, out: &mut [f32]) -> usize {
        let mut phase = self.phase;
        for (i, frame) in out.chunks_exact_mut(2).enumerate() {
            let index = phase as usize * 2;
            if index >= self.samples.len() { return i * 2; }
            for (c, value) in frame.iter_mut().enumerate() {
                let a = self.samples[index + c];
                let b = self.samples.get(index + c + 2).copied().unwrap_or(a);
                *value = (a + (b - a) * phase.fract() as f32) * volume;
            }
            phase += step;
        }
        out.len()
    }
    // Submitted time minus hardware latency. An outdated timing packet cannot run the clock backwards.
    fn advance(&mut self, elapsed: f64, rate: f64) -> f64 {
        let delta = (elapsed - self.heard).max(0.);
        self.heard += delta;
        delta * rate
    }
    fn consume(&mut self, frames: usize, step: f64) {
        self.sent += frames as u64;
        self.phase += frames as f64 * step;
        let n = (self.phase as usize).min(self.samples.len() / 2);
        drop(self.samples.drain(..2 * n));
        self.phase -= n as f64;
    }
}

const STOPPED: &str = "INTERNAL:decoder thread stopped";
type Opening = Receiver<Result<Track, String>>;
fn poll<T>(rx: &Receiver<Result<T, String>>) -> Option<Result<T, String>> {
    match rx.try_recv() {
        Ok(result) => Some(result),
        Err(TryRecvError::Empty) => None,
        Err(TryRecvError::Disconnected) => Some(Err(STOPPED.into())),
    }
}
struct Track {
    paused: tokio::sync::watch::Sender<bool>,
    reopen: Option<(String, Vec<String>)>,
    info: Info, protocol: Arc<AtomicI32>, hz: u32,
    audio: Audio, frames: VecDeque<Frame>, from: i64, eof: bool, sound: bool,
    request: SyncSender<Option<i64>>, packets: Receiver<Result<Option<Packet>, String>>,
    waiting: Option<Instant>, seek_to: Option<i64>, seeking: Arc<AtomicBool>, error: Option<String>, _stop: DropGuard,
}
impl Track {
    fn start(mut client: Client, url: String, fields: Vec<String>, stream: Option<Pipe>,
        hz: u32, video: bool, muted: bool) -> Opening {
        client.stop = client.stop.child_token();
        let (ready, opening) = sync_channel(1);
        let (request, work) = sync_channel(1);
        // 20 ms, at worst one stereo frame per packet, plus the batch terminator.
        let batch = (hz as usize).div_ceil(50);
        let (send, packets) = sync_channel(batch + 1);
        let stopped = client.stop.clone();
        let seeking = Arc::new(AtomicBool::new(false));
        let _ = std::thread::Builder::new().name("lapis-decode".into()).spawn(move || {
            let open = || {
                let stop = client.stop.clone().drop_guard();
                let api = Api::load()?;
                let input = Reader::open(client, url.clone(), fields.clone(), stream)?;
                let protocol = input.protocol.clone();
                let paused = input.paused.clone();
                let mut decoder = Decoder::open(api, input, hz, video, !muted)?;
                let mut info = decoder.info;
                if info.seekable == 0 && protocol.load(Ordering::Acquire) >= 0 { info.duration = -1; }
                let sound = !muted && info.audio != 0;
                if (video && info.video == 0) || (!video && !sound) { return Err(EMPTY.to_string()); }
                let reopen = (info.seekable == 0).then_some((url, fields));
                let mut track = Self { paused, reopen, info, protocol, hz, audio: Audio::default(), frames: VecDeque::new(),
                    from: 0, eof: false, sound, request, packets, waiting: None, seek_to: None,
                    seeking: seeking.clone(), error: None, _stop: stop };
                while track.audio.samples.is_empty() && track.frames.is_empty() {
                    track.accept(decoder.packet()?);
                    if track.eof { return Err(EMPTY.into()); }
                }
                Ok((track, decoder))
            };
            let (track, mut decoder) = match open() {
                Ok(pair) => pair,
                Err(e) => { let _ = ready.send(Err(e)); return; }
            };
            if ready.send(Ok(track)).is_err() { return; }
            let interrupted = || stopped.is_cancelled() || seeking.load(Ordering::Acquire);
            let mut decode = |target: Option<i64>| {
                if interrupted() { return Ok(None); }
                if let Some(us) = target { decoder.seek(us)?; }
                let mut left = batch;
                while left > 0 && !interrupted() {
                    let packet = decoder.packet()?;
                    left = match &packet {
                        Packet::Sound(_, data) => left.saturating_sub(data.len() / 2),
                        _ => 0,
                    };
                    // Publish before the next read, which may stall.
                    if send.send(Ok(Some(packet))).is_err() { break; }
                }
                Ok(None)
            };
            while let Ok(target) = work.recv() {
                if send.send(decode(target)).is_err() { break; }
            }
        });
        opening
    }
    fn accept(&mut self, packet: Packet) {
        match packet {
            Packet::End => self.eof = true,
            Packet::Image(frame) if frame.pts >= self.from => self.frames.push_back(frame),
            Packet::Sound(pts, data) if self.sound => {
                self.audio.append(&data, pts, self.from, self.info.duration, self.hz);
            }
            _ => (),
        }
    }
    fn seek(&mut self, us: i64) -> Result<(), String> {
        if self.info.seekable == 0 { return Err("UNSUPPORTED_OPTION:Cannot seek in a stream. Open a new player at the desired time.".into()); }
        self.seek_to = Some(us);
        self.seeking.store(true, Ordering::Release);
        self.error = None;
        self.from = us;
        self.frames.clear();
        self.audio = Audio::default();
        self.eof = false;
        Ok(())
    }
    // One request in flight. Coalesce seeks and discard the reply from the previous position.
    fn decode(&mut self, need: bool, pending: Option<&Frame>) -> Result<bool, String> {
        if let Some(e) = self.error.take() { return Err(e); }
        while self.waiting.is_some() {
            let Some(reply) = poll(&self.packets) else { return Ok(false) };
            if let Ok(Some(packet)) = reply {
                if self.seek_to.is_none() { self.accept(packet); }
                continue;
            }
            self.waiting = None;
            if let (None, Err(e)) = (self.seek_to, reply) {
                if self.audio.samples.is_empty() { return Err(e); }
                // Give queued sound a turn at the device before reporting failure.
                self.error = Some(e);
                return Ok(true);
            }
        }
        // At 3840×2160 10-bit, reserve 49,766,400 bytes for a possible 4:4:4 packet.
        // Including pending and queued pictures, at most 99,532,800 bytes (4 × 4:2:0).
        if self.seek_to.is_some() || (need && self.room() && self.frames.len() + usize::from(pending.is_some()) < 4
            && self.frames.iter().chain(pending).map(Frame::bytes).sum::<usize>() <= 3840 * 2160 * 6) {
            self.seeking.store(false, Ordering::Release);
            self.request.try_send(self.seek_to.take()).map_err(|_| STOPPED)?;
            self.waiting = Some(Instant::now());
            return Ok(true);
        }
        Ok(false)
    }
    fn room(&self) -> bool {
        !self.eof && self.frames.len() < 4 && self.audio.samples.len() < self.hz as usize / 4
    }
    fn written(&self) -> bool { self.eof && self.audio.samples.is_empty() }
}
pub(super) struct Slot(pub u32);
impl Drop for Slot {
    fn drop(&mut self) { if self.0 != 0 { external::release(self.0); } }
}

pub struct Player {
    client: Client, slot: Arc<Slot>, pulse: Option<Pulse>, current: Track, next: Option<Track>,
    preparing: Option<(CancellationToken, Opening, oneshot::Sender<String>)>, replay: Option<Opening>,
    track: u32, state: &'static str, position: f64, now: Instant, rate: f64, volume: f32,
    pending: Option<Frame>, last_picture: Option<i64>, drained: bool,
}
impl Drop for Player {
    fn drop(&mut self) { self.cancel_next(); }
}
impl Player {
    pub fn open(client: Client, url: String, fields: Vec<String>, video: bool, muted: bool,
        pipe: Pipe) -> Result<Self, String> {
        let stream = url.is_empty().then_some(pipe);
        let mut pulse = if muted { None } else { Pulse::open(|| client.stop.is_cancelled()).ok() };
        let hz = pulse.as_ref().map_or(48000, |p| p.rate);
        let current = Track::start(client.clone(), url, fields, stream, hz, video, muted)
            .recv().map_err(|_| STOPPED)??;
        if !current.sound { pulse = None; }
        Ok(Self {
            client, slot: Arc::new(Slot(if video { external::create() } else { 0 })), pulse, current, next: None, preparing: None, replay: None,
            track: 0, state: "paused", position: 0., now: Instant::now(), rate: 1., volume: 1.,
            pending: None, last_picture: None, drained: false,
        })
    }
    pub fn publish(&self, v: &mut Snapshot) -> bool {
        let t = &self.current;
        let i = &t.info;
        let changed = v.state != self.state || v.track != self.track;
        v.state.clear();
        v.state.push_str(self.state);
        v.position = self.position;
        v.duration = i.duration;
        v.track = self.track;
        v.protocol = t.protocol.clone();
        v.slot.get_or_insert_with(|| self.slot.clone());
        (v.width, v.height) = if i.turns % 2 == 1 { (i.height, i.width) } else { (i.width, i.height) };
        v.buffered = if t.eof && i.duration >= 0 { i.duration as f64 }
            else if t.sound { self.position + t.audio.samples.len() as f64 * SECOND / (2. * t.hz as f64) }
            else { t.frames.back().map_or(0., |f| f.pts as f64) };
        changed
    }
    fn seek(&mut self, us: i64) -> Result<(), String> {
        let end = self.current.info.duration;
        let target = if end < 0 { us } else { us.min(end) };
        self.current.seek(target)?;
        if let Some(p) = &mut self.pulse { p.control(false, true)?; }
        if let Some(next) = self.next.as_mut().filter(|n| n.audio.sent > 0) { next.seek(0)?; }
        self.pending = None;
        self.last_picture = None;
        self.drained = false;
        self.position = target as f64;
        self.now = Instant::now();
        if self.state == "ended" { self.state = "paused"; }
        Ok(())
    }
    pub fn reopening(&self) -> bool { self.replay.is_some() }
    pub fn command(&mut self, cmd: Action) -> Result<(), String> {
        match cmd {
            Action::Play(pipe) if self.state != "playing" => {
                if self.current.sound && self.pulse.is_none() { return Err(NO_DEVICE.into()); }
                if self.state == "ended" {
                    if let Some((url, fields)) = self.current.reopen.clone().filter(|(url, _)| !url.is_empty() || pipe.is_some()) {
                        self.replay = Some(Track::start(self.client.clone(), url, fields, pipe, self.current.hz,
                            self.slot.0 != 0, !self.current.sound));
                        self.position = 0.;
                        self.last_picture = None;
                        self.pending = None;
                        self.drained = false;
                    } else { self.seek(0)?; }
                }
                if let Some(p) = &mut self.pulse { p.control(false, false)?; }
                self.current.paused.send_replace(false);
                self.now = Instant::now();
                self.state = "playing";
            }
            Action::Pause if self.state == "playing" => {
                if let Some(p) = &mut self.pulse { p.control(true, false)?; }
                self.current.paused.send_replace(true);
                self.state = "paused";
            }
            Action::Seek(us) => self.seek(us)?,
            Action::Rate(r) if (0.5..=2.).contains(&r) => self.rate = r,
            Action::Volume(v) if v.is_finite() => self.volume = v.clamp(0., 1.),
            Action::Play(_) | Action::Pause => (),
            _ => return Err(INVALID.into()),
        }
        Ok(())
    }
    fn cancel_next(&mut self) {
        if let Some((stop, _, old)) = self.preparing.take() {
            stop.cancel();
            let _ = old.send("USER_CANCELLED:next track replaced".into());
        }
        self.next = None;
    }
    pub fn prepare(&mut self, url: String, fields: Vec<String>, reply: oneshot::Sender<String>) {
        self.cancel_next();
        if url.is_empty() { let _ = reply.send(String::new()); return; }
        let stop = self.client.stop.child_token();
        let client = Client { stop: stop.clone(), ..self.client.clone() };
        self.preparing = Some((stop, Track::start(client, url, fields, None, self.current.hz, false, false), reply));
    }
    fn sound(&mut self, wall: f64) -> Result<(), String> {
        let Some(p) = &mut self.pulse else { return Ok(()) };
        let hz = p.rate as f64;
        let mut space = [0.; 4096];
        // Once the last sample is queued, fill the same stream with the start of the next track.
        // Report the handoff only when the device has reached the boundary.
        let audio = match &mut self.next {
            Some(next) if self.current.written() => &mut next.audio,
            _ => &mut self.current.audio,
        };
        let n = audio.render(self.rate, self.volume, &mut space);
        let (frames, latency) = p.pump(&space[..n])?;
        audio.consume(frames, self.rate);
        if let Some(delay) = latency {
            let sent_next = self.next.as_ref().map_or(0, |t| t.audio.sent);
            let elapsed = (self.current.audio.sent + sent_next - frames as u64) as f64 * SECOND / hz - delay.max(0) as f64;
            let boundary = self.current.audio.sent as f64 * SECOND / hz;
            self.position += self.current.audio.advance(elapsed.min(boundary), self.rate);
            // A queue of pictures can precede audio EOF. Run only as far as decoded video.
            if elapsed >= boundary && self.current.waiting.is_none() && self.current.audio.samples.is_empty() {
                if let Some(last) = self.current.frames.back() {
                    self.position += wall.min((last.pts as f64 - self.position).max(0.));
                }
            }
            if self.current.written() && elapsed + SECOND / hz >= boundary {
                if let Some(next) = self.next.take() {
                    self.current = next;
                    self.position = self.current.audio.advance(elapsed - boundary, self.rate);
                    self.track += 1;
                } else if self.preparing.is_none() { self.drained = true; }
            }
        }
        Ok(())
    }
    fn pictures(&mut self) {
        let t = &mut self.current;
        while t.frames.front().is_some_and(|f| f.pts as f64 <= self.position || (self.state == "paused" && self.last_picture.is_none())) {
            // Only the latest due picture survives a late wake.
            self.pending = t.frames.pop_front();
            self.last_picture = self.pending.as_ref().map(|f| f.pts);
        }
        if self.state == "playing" && t.room() && t.frames.is_empty()
            && self.pending.as_ref().is_some_and(|f| self.position - f.pts as f64 > 40_000.) { return; }
        if self.pending.as_ref().is_some_and(|f| f.show(self.slot.0, t.info.turns as u32)) {
            self.pending = None;
        }
    }
    pub fn tick(&mut self) -> Result<Duration, String> {
        if let Some(result) = self.preparing.as_ref().and_then(|(_, opening, _)| poll(opening)) {
            let (_, _, reply) = self.preparing.take().unwrap();
            let result = result.map(|track| self.next = Some(track));
            let _ = reply.send(result.err().unwrap_or_default());
        }
        if let Some(opening) = &self.replay {
            let Some(track) = poll(opening) else { return Ok(Duration::from_millis(4)) };
            self.current = track?;
            self.replay = None;
            self.now = Instant::now();
        }
        if self.current.audio.samples.len() + self.next.as_ref().map_or(0, |t| t.audio.samples.len()) > self.current.hz as usize {
            return Err("INTERNAL:audio queue exceeds 500 ms".into());
        }
        let playing = self.state == "playing";
        let now = Instant::now();
        if !playing {
            if let Some(p) = &mut self.pulse { p.pump(&[])?; }
        } else {
            let wall = now.duration_since(self.now).as_secs_f64() * SECOND * self.rate;
            if self.current.sound && !self.drained { self.sound(wall)?; }
            else if self.current.eof || !self.current.frames.is_empty() {
                self.position += wall;
            }
        }
        self.now = now;
        if self.slot.0 != 0 { self.pictures(); }
        let t = &mut self.current;
        if playing && t.written() && t.frames.is_empty() && (!t.sound || self.drained) {
            if self.slot.0 != 0 && self.last_picture.is_none() && t.from == 0 { return Err(EMPTY.into()); }
            let duration = t.info.duration;
            if self.slot.0 == 0 || duration < 0 || self.position >= duration as f64 {
                if duration >= 0 { self.position = duration as f64; }
                if let Some(p) = &mut self.pulse { p.control(true, false)?; }
                self.state = "ended";
            }
        }
        let need_picture = self.slot.0 != 0 && self.last_picture.is_none();
        let mut requested = t.decode(playing || need_picture, self.pending.as_ref())?;
        if let Some(next) = &mut self.next {
            requested |= next.decode(t.eof || next.audio.samples.len() < next.hz as usize / 8, None)?;
        }
        if requested { return Ok(Duration::ZERO); }
        let recent = t.waiting.is_some_and(|start| start.elapsed() < Duration::from_millis(4));
        Ok(Duration::from_millis(if recent { 1 } else if playing { 4 } else { 25 }))
    }
}
