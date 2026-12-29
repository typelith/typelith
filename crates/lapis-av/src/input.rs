//! The decoder waits on bytes, never the isolate. Dropping a window drops the live HTTP exchange.
use http::{HeaderMap, HeaderName, HeaderValue};
use lapis_host::external::av::Input;
use lith_io::http_client::{headers, Body, BodyReader, Pool, Request, TIMEOUT};
use std::{fs::File, io::{Read, Seek, SeekFrom}, sync::{Arc, atomic::{AtomicI32, Ordering}}};
use tokio::{io::{AsyncReadExt, AsyncWriteExt, DuplexStream}, runtime::Handle, sync::{mpsc, Semaphore}};
use tokio_util::sync::CancellationToken;
use url::Url;

#[cfg(test)]
mod tests;

const RANGE: usize = 1 << 20;
const WINDOW: usize = 8 << 20;
const BAD: &str = "INTERNAL:media request failed";
const TIMEOUT_TEXT: &str = "TIMED_OUT:media read timed out after 30 seconds";
const CANCEL: &str = "USER_CANCELLED:read cancelled";
const INVALID: &str = "UNSUPPORTED_OPTION:invalid media request";
pub type Pipe = mpsc::Receiver<Option<Vec<u8>>>;
#[derive(Clone)]
pub struct Client {
    pub rt: Handle,
    pub stop: CancellationToken,
    pub http: Pool,
}
impl Client {
    fn wait<T>(&self, work: impl std::future::Future<Output = T>) -> Result<T, String> {
        self.rt.block_on(async {
            self.stop.run_until_cancelled(tokio::time::timeout(TIMEOUT, work)).await
                .ok_or(CANCEL)?.map_err(|_| TIMEOUT_TEXT.into())
        })
    }
}
#[derive(Clone)]
struct Remote { url: Url, fields: HeaderMap, protocol: Arc<AtomicI32> }

enum Window { Live(BodyReader), Buffered(Buffer) }
struct Buffer { space: Arc<Semaphore>, bytes: DuplexStream, task: tokio::task::JoinHandle<Result<(), String>> }
impl Drop for Buffer { fn drop(&mut self) { self.task.abort(); } }

impl Remote {
    async fn fetch(&mut self, http: &Pool, at: i64) -> Result<(Body, i64, i64), String> {
        let last = at.saturating_add(RANGE as i64 - 1);
        for _ in 0..=20 {
            if !matches!(self.url.scheme(), "http" | "https") || self.url.password().is_some() || !self.url.username().is_empty() {
                return Err(INVALID.into());
            }
            let mut fields = self.fields.clone();
            fields.insert("range", format!("bytes={at}-{last}").parse().map_err(|_| INVALID)?);
            fields.insert("accept-encoding", HeaderValue::from_static("identity"));
            let r = http.fetch(Request::get(self.url.to_string(), fields)).await
                .map_err(|e| if e.code == "ETIMEDOUT" { TIMEOUT_TEXT } else { BAD })?;
            let head = headers::outbound(&r.headers).map_err(|_| BAD)?;
            let field = |k: &str| head.get(k).and_then(|v| v.to_str().ok()).ok_or(BAD);
            if matches!(r.status, 301 | 302 | 303 | 307 | 308) {
                let next = self.url.join(field("location")?).map_err(|_| BAD)?;
                if next.origin() != self.url.origin() { self.fields.clear(); }
                self.url = next;
                continue;
            }
            self.protocol.store(i32::from(self.url.scheme() == "https"), Ordering::Release);
            if r.status == 200 && at == 0 { return Ok((r.body, -1, -1)); }
            if r.status != 206 { return Err(format!("{BAD} (HTTP {})", r.status)); }
            let (range, size) = field("content-range")?.strip_prefix("bytes ").and_then(|s| s.split_once('/')).ok_or(BAD)?;
            let (start, end) = range.split_once('-').ok_or(BAD)?;
            let number = |s: &str| s.parse::<i64>().map_err(|_| BAD);
            let (end, size) = (number(end)?, number(size)?);
            if number(start)? != at || !(at..=last).contains(&end) || end >= size { return Err(BAD.into()); }
            return Ok((r.body, size, end + 1));
        }
        Err(BAD.into())
    }
    fn window(mut self, client: &Client, mut at: i64, expected: Option<i64>) -> Result<(Window, i64), String> {
        let (body, size, end) = client.wait(self.fetch(&client.http, at))??;
        if expected.is_some_and(|s| s != size) { return Err(BAD.into()); }
        if size < 0 {
            if let Body::Stream(stream) = body {
                return Ok((Window::Live(stream.caller_managed()), size));
            }
        }
        let (bytes, mut writer) = tokio::io::duplex(WINDOW);
        let http = client.http.clone();
        let space = Arc::new(Semaphore::new(WINDOW));
        let free = space.clone();
        let task = client.rt.spawn(async move {
            let mut first = Some((body, size, end));
            loop {
                let capacity = free.acquire_many(RANGE as u32).await.unwrap();
                let (body, total, end) = match first.take() {
                    Some(v) => v,
                    None => self.fetch(&http, at).await?,
                };
                if total != size { return Err(BAD.into()); }
                let count = match body {
                    Body::Bytes(b) => writer.write_all(&b).await.map(|_| b.len() as u64),
                    Body::Stream(mut s) => tokio::io::copy(&mut s, &mut writer).await,
                    Body::Empty => Ok(0),
                };
                let count = count.map_err(|e| match e.get_ref().and_then(|e| e.downcast_ref::<lith::Error>()) {
                    Some(lith::Error::System(err)) if err.code == "ETIMEDOUT" => TIMEOUT_TEXT,
                    _ => BAD,
                })?;
                if size < 0 { return Ok(()); }
                capacity.forget();
                if count > RANGE as u64 { return Err(BAD.into()); }
                free.add_permits(RANGE - count as usize);
                at += count as i64;
                if at != end { return Err(BAD.into()); }
                if at == size { return Ok(()); }
            }
        });
        Ok((Window::Buffered(Buffer { space, bytes, task }), size))
    }
}
enum Data {
    File(File),
    Remote(Box<Remote>, Option<Window>),
    Stream(Pipe, std::io::Cursor<Vec<u8>>),
}
pub struct Reader {
    pub paused: tokio::sync::watch::Sender<bool>,
    failure: Option<String>, data: Data, size: i64, client: Client, pub protocol: Arc<AtomicI32>,
}
impl Reader {
    pub fn open(client: Client, path: String, headers: Vec<String>, stream: Option<Pipe>) -> Result<Self, String> {
        let protocol = Arc::new(AtomicI32::new(-1));
        let (data, size) = if let Some(pipe) = stream {
            (Data::Stream(pipe, std::io::Cursor::default()), -1)
        } else if let Some(url) = Url::parse(&path).ok().filter(|u| matches!(u.scheme(), "http" | "https")) {
            if headers.len() > 2 * lith_io::http_client::MAX_HEADERS { return Err(INVALID.into()); }
            let mut fields = HeaderMap::new();
            for pair in headers.chunks_exact(2) {
                fields.append(HeaderName::from_bytes(pair[0].as_bytes()).map_err(|_| INVALID)?,
                    HeaderValue::from_str(&pair[1]).map_err(|_| INVALID)?);
            }
            let fields = headers::outbound(&headers::encode(&fields)).map_err(|_| INVALID)?;
            let remote = Remote { url, fields, protocol: protocol.clone() };
            let (window, size) = remote.clone().window(&client, 0, None)?;
            (Data::Remote(Box::new(remote), Some(window)), size)
        } else {
            if !headers.is_empty() { return Err(INVALID.into()); }
            let path = match Url::parse(&path) {
                Ok(u) => u.to_file_path().map_err(|_| INVALID)?,
                Err(_) => path.into(),
            };
            if !path.is_file() { return Err("INTERNAL:expected a media file".into()); }
            let file = File::open(path).map_err(|_| "INTERNAL:cannot open media file")?;
            let size = file.metadata().map_err(|_| BAD)?.len() as i64;
            (Data::File(file), size)
        };
        Ok(Self { paused: tokio::sync::watch::channel(false).0, failure: None, data, size, client, protocol })
    }
    fn read_bytes(&mut self, bytes: &mut [u8]) -> Result<usize, String> {
        if self.client.stop.is_cancelled() { return Err(CANCEL.into()); }
        let n = match &mut self.data {
            Data::File(f) => Read::read(f, bytes),
            Data::Remote(_, Some(Window::Live(body))) => {
                // Suspend an in-flight read and its deadline together on pause.
                let mut pause = self.paused.subscribe();
                return self.client.rt.block_on(async {
                    loop {
                        let active = !*pause.borrow_and_update();
                        tokio::select! {
                            _ = self.client.stop.cancelled() => return Err(CANCEL.into()),
                            _ = pause.changed() => continue,
                            n = body.read(bytes), if active => return n.map_err(|_| BAD.into()),
                            _ = tokio::time::sleep(TIMEOUT), if active => return Err(TIMEOUT_TEXT.into()),
                        }
                    }
                });
            }
            Data::Remote(_, window) => {
                let Some(Window::Buffered(w)) = window else { return Ok(0) };
                let n = self.client.wait(w.bytes.read(bytes))?.map_err(|_| BAD)?;
                if self.size >= 0 { w.space.add_permits(n); }
                if n == 0 {
                    self.client.wait(&mut w.task)?.map_err(|_| BAD)??;
                    *window = None;
                }
                return Ok(n);
            }
            Data::Stream(pipe, part) => {
                if pipe.is_closed() && pipe.is_empty() { return Ok(0); }
                if part.position() == part.get_ref().len() as u64 {
                    let b = self.client.wait(pipe.recv())?.flatten().ok_or(BAD)?;
                    if b.is_empty() { pipe.close(); return Ok(0); }
                    *part = std::io::Cursor::new(b);
                }
                std::io::Read::read(part, bytes)
            }
        };
        n.map_err(|_| BAD.into())
    }
}
impl Input for Reader {
    fn size(&self) -> i64 { self.size }
    fn failure(&self) -> Option<&str> { self.failure.as_deref() }
    fn read(&mut self, bytes: &mut [u8]) -> Result<usize, String> {
        self.read_bytes(bytes).inspect_err(|e| self.failure = Some(e.clone()))
    }
    fn seek(&mut self, offset: i64) -> bool {
        if !(0..=self.size).contains(&offset) { return false; }
        match &mut self.data {
            Data::File(f) => f.seek(SeekFrom::Start(offset as u64)).is_ok(),
            Data::Remote(remote, window) => {
                *window = None;
                if offset == self.size { return true; }
                *window = remote.as_ref().clone().window(&self.client, offset, Some(self.size))
                    .inspect_err(|e| self.failure = Some(e.clone())).ok().map(|v| v.0);
                window.is_some()
            }
            Data::Stream(..) => false,
        }
    }
}
