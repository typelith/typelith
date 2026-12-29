//! Each worker owns one outstanding decode. Completed pixels waiting for quota
//! are parked beside the workers, so that a large image does not keep a small
//! one from being decoded. Dropping a session disconnects the queues without
//! joining a codec from the frame thread. Workers never touch the UI heap.
use super::{Decoded, Error, MAX_FILE, Result};
use std::sync::mpsc::{Receiver, SyncSender, TryRecvError, sync_channel};

type Output = Result<(Decoded, f32)>;

/// External premultiplied RGBA8 decoder registered by custom `liblith.a` crates
/// (e.g. `native://pdf/...`) so rendered bitmaps upload directly to `lapis-gpu`
/// without PNG encoding or TS byte copies.
pub type ExternalDecoder = fn(&str, f32, bool) -> Option<Result<(Decoded, f32)>>;

static EXTERNAL_DECODERS: parking_lot::Mutex<Vec<(&'static str, ExternalDecoder)>> =
    parking_lot::Mutex::new(Vec::new());

pub fn register_external_decoder(prefix: &'static str, decoder: ExternalDecoder) {
    let mut list = EXTERNAL_DECODERS.lock();
    if !list.iter().any(|(p, _)| *p == prefix) {
        list.push((prefix, decoder));
    }
}

pub(crate) fn decode_asset(uri: &str, scale: f32, dark: bool) -> Output {
    let ext = EXTERNAL_DECODERS
        .lock()
        .iter().find(|(p, _)| uri.starts_with(*p)).map(|(_, f)| *f);
    if let Some(decoder) = ext {
        if let Some(res) = decoder(uri, scale, dark) {
            return res;
        }
    }
    let (bytes, density) = lith_core::assets::read_with_density(uri, scale, dark, MAX_FILE as u64 + 1)
        .map_err(|e| Error(if e.kind() == std::io::ErrorKind::NotFound { 102 } else { 103 }))?;
    if bytes.len() > MAX_FILE {
        return Err(Error(104));
    }
    Ok((super::decode(&bytes)?, density))
}

struct Job {
    uri: String,
    bytes: Option<Vec<u8>>,
    scale: f32,
    dark: bool,
}

impl Job {
    fn run(self) -> Output {
        if let Some(bytes) = self.bytes {
            return Ok((super::decode(&bytes)?, 1.0));
        }
        decode_asset(&self.uri, self.scale, self.dark)
    }
}

struct Worker {
    tx: SyncSender<Job>,
    rx: Receiver<Output>,
    key: Option<String>,
    waiting: Option<(Decoded, f32)>,
}

/// How many pixels may be parked; above it a result keeps its worker (back-pressure).
const PARKED_PIXELS: usize = super::MAX_PIXELS;

impl Worker {
    fn start() -> Result<Self> {
        let (tx, jobs) = sync_channel::<Job>(1);
        let (done, rx) = sync_channel(1);
        let session = lapis_host::session::current();
        std::thread::Builder::new().name("lapis-image".into()).spawn(move || {
            while let Ok(job) = jobs.recv() {
                let out = job.run();
                if done.send(out).is_err() {
                    break;
                }
                session.wake();
            }
        }).map_err(|_| Error(103))?;
        Ok(Self { tx, rx, key: None, waiting: None })
    }
}

pub(crate) struct Decoders {
    workers: Vec<Worker>,
    limit: usize,
    parked: Vec<(String, (Decoded, f32))>,
}

impl Default for Decoders {
    fn default() -> Self {
        let limit = std::thread::available_parallelism().map_or(1, |n| (n.get() - 1).clamp(1, 4));
        Self { workers: Vec::new(), limit, parked: Vec::new() }
    }
}

impl Decoders {
    #[cfg(feature = "os-tester")]
    pub(crate) fn image_workers_occupied(&self) -> usize {
        self.workers.iter().filter(|worker| worker.key.is_some()).count()
    }

    /// Ask for Blob bytes only when there is space and no job for this key.
    pub(crate) fn accepts(&self, key: &str) -> bool {
        self.parked.iter().all(|(k, _)| k != key)
            && self.workers.iter().all(|w| w.key.as_deref() != Some(key))
            && (self.workers.len() < self.limit || self.workers.iter().any(|w| w.key.is_none()))
    }

    /// Poll from the frame callback. No blocking wait, even when saturated.
    pub(crate) fn poll(&mut self, key: &str, uri: &str, scale: f32, dark: bool, bytes: Option<Vec<u8>>) -> Option<Output> {
        if bytes.as_ref().is_some_and(|data| data.len() > MAX_FILE) {
            return Some(Err(Error(104)));
        }
        if let Some(index) = self.parked.iter().position(|(k, _)| k == key) {
            return Some(Ok(self.parked.swap_remove(index).1));
        }
        if let Some(index) = self.workers.iter().position(|w| w.key.as_deref() == Some(key)) {
            let worker = &mut self.workers[index];
            if let Some(out) = worker.waiting.take() {
                worker.key = None;
                return Some(Ok(out));
            }
            return match worker.rx.try_recv() {
                Ok(out) => {
                    worker.key = None;
                    Some(out)
                }
                Err(TryRecvError::Empty) => None,
                Err(TryRecvError::Disconnected) => {
                    self.workers.swap_remove(index);
                    Some(Err(Error(103)))
                }
            };
        }
        if self.workers.len() < self.limit && self.workers.iter().all(|w| w.key.is_some()) {
            match Worker::start() {
                Ok(worker) => self.workers.push(worker),
                Err(e) => return Some(Err(e)),
            }
        }
        let worker = self.workers.iter_mut().find(|w| w.key.is_none())?;
        let job = Job { uri: uri.to_owned(), scale, dark, bytes };
        if worker.tx.try_send(job).is_err() {
            return Some(Err(Error(103)));
        }
        worker.key = Some(key.to_owned());
        None
    }

    /// Explicit headless steps publish one deterministic frame. Only the
    /// caller driving that step waits, never the compositor or a vsync tick.
    pub(crate) fn finish_step(&mut self, key: &str) -> Option<Output> {
        let worker = self.workers.iter_mut().find(|w| w.key.as_deref() == Some(key))?;
        worker.key = None;
        Some(worker.waiting.take().map_or_else(|| worker.rx.recv().unwrap_or(Err(Error(103))), Ok))
    }

    /// Called immediately after receiving a result. Keep it until the UI can
    /// adopt it, without another transfer or decode.
    pub(crate) fn defer(&mut self, key: &str, output: (Decoded, f32)) {
        let parked: usize = self.parked.iter().map(|(_, o)| o.0.pixels.len()).sum();
        if parked + output.0.pixels.len() <= PARKED_PIXELS {
            self.parked.push((key.to_owned(), output));
            return;
        }
        let worker = self.workers.iter_mut().find(|w| w.key.is_none()).expect("just polled");
        worker.key = Some(key.to_owned());
        worker.waiting = Some(output);
    }

    /// A removed node cannot consume its result. Keep the worker occupied
    /// until its decode finishes so churn cannot bypass the quota.
    pub(crate) fn discard(&mut self, key: &str) {
        self.parked.retain(|(k, _)| k != key);
        for worker in &mut self.workers {
            if worker.key.as_deref() == Some(key) {
                worker.key = if worker.waiting.take().is_some() { None } else { Some(String::new()) };
            }
        }
    }

    pub(crate) fn reap(&mut self) {
        self.workers.retain_mut(|worker| {
            if worker.key.as_deref() == Some("") {
                match worker.rx.try_recv() {
                    Ok(_) => worker.key = None,
                    Err(TryRecvError::Disconnected) => return false,
                    Err(TryRecvError::Empty) => {}
                }
            }
            true
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn background_blob_decode_preserves_pixels() {
        let mut pool = Decoders::default();
        assert!(pool.accepts("blob:1"));
        let png = include_bytes!("../../tests/fixtures/stored.png");
        assert!(pool.poll("blob:1", "", 2., true, Some(png.to_vec())).is_none());
        assert!(!pool.accepts("blob:1"));
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
        loop {
            if let Some(result) = pool.poll("blob:1", "", 2., true, None) {
                let (decoded, density) = result.unwrap();
                assert_eq!(density, 1.);
                assert_eq!(decoded.pixels, crate::image::decode(png).unwrap().pixels);
                break;
            }
            assert!(std::time::Instant::now() < deadline);
            std::thread::yield_now();
        }
    }

    /// 13-36: results waiting for quota do not keep a small image from being decoded.
    #[test]
    fn parked_results_do_not_hold_the_workers() {
        let mut pool = Decoders::default();
        let png = include_bytes!("../../tests/fixtures/stored.png");
        let blob = || Some(png.to_vec());
        for n in 0..pool.limit {
            let key = n.to_string();
            assert!(pool.poll(&key, "", 1., false, blob()).is_none());
            let output = pool.finish_step(&key).unwrap().unwrap();
            pool.defer(&key, output);
        }
        assert!(pool.accepts("small"));
        assert!(!pool.accepts("0"), "a parked result needs no bytes again");
        assert!(pool.poll("small", "", 1., false, blob()).is_none());
        assert!(pool.finish_step("small").unwrap().is_ok());
        assert!(matches!(pool.poll("0", "", 1., false, None), Some(Ok(_))));
    }

    #[test]
    fn bounded_jobs_and_abandoned_result() {
        let mut pool = Decoders::default();
        assert!((1..=4).contains(&pool.limit));
        for n in 0..=pool.limit {
            assert!(pool.poll(&n.to_string(), "", 1., false, Some(b"bad".to_vec())).is_none());
        }
        assert_eq!(pool.workers.len(), pool.limit);
        assert!(!pool.accepts("third"));
        pool.discard("0");
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
        loop {
            pool.reap();
            if let Some(result) = pool.poll("third", "", 1., false, Some(b"bad".to_vec())) {
                assert!(result.is_err());
                break;
            }
            assert!(std::time::Instant::now() < deadline);
            std::thread::yield_now();
        }
    }
}
