//! Process-wide `stabby` service bridges:
//! - [`TokioService`] (`KIND = 1 << 32 | 0x10`): single shared Tokio task scheduler, blocking pool, timer wheel, and reactor fd registration;
//! - [`CryptoService`] (`KIND = 1 << 32 | 0x11`): single shared `ring` cryptographic provider for `rustls`;
//! - [`TrustRootsService`] (`KIND = 1 << 32 | 0x12`): single zero-copy built-in trust root store (`webpki-roots`).

use super::stable::{get_bridge, set_bridge, Endpoint, Step, PENDING, READY};
use parking_lot::Mutex;
use stabby::{
    boxed::Box as SBox,
    dynptr,
    future::StableWaker,
    slice::{Slice, SliceMut},
    sync::Arc as SArc,
};
use std::{
    collections::BTreeMap,
    future::{poll_fn, Future},
    io,
    panic::{catch_unwind, AssertUnwindSafe},
    pin::Pin,
    sync::atomic::{AtomicU64, Ordering},
    task::{Context, Poll},
    time::Duration,
};

// ---- Tokio executor, timer, and reactor bridge ---------------------------------------------------------------

#[stabby::stabby]
pub trait ForeignTask {
    /// Returns `READY` (0) when finished, `PENDING` (1) when waiting on `waker`.
    extern "C" fn poll<'a>(&'a mut self, waker: StableWaker<'a>) -> u8;
}

#[stabby::stabby]
pub trait ForeignBlocking {
    extern "C" fn run(&mut self);
}

#[stabby::stabby]
pub trait ForeignWake {
    extern "C" fn wake(&self);
}

#[stabby::stabby]
pub trait ForeignAbort {
    extern "C" fn abort(&self);
}

pub type GivenTask = dynptr!(SBox<dyn ForeignTask + Send>);
pub type GivenBlocking = dynptr!(SBox<dyn ForeignBlocking + Send>);
pub type GivenWake = dynptr!(SArc<dyn ForeignWake + Send + Sync>);
pub type GivenAbort = dynptr!(SBox<dyn ForeignAbort + Send + Sync>);

#[stabby::stabby]
pub trait TokioService {
    extern "C" fn spawn(&self, task: GivenTask) -> GivenAbort;
    extern "C" fn spawn_blocking(&self, job: GivenBlocking);
    extern "C" fn sleep_ns(&self, nanos: u64, wake: GivenWake) -> GivenAbort;
    /// Registers an OS descriptor (Unix raw fd) with the host reactor (`interest`: bit 1 = read, bit 2 = write). Returns 0 on error.
    extern "C" fn fd_register(&self, fd: i32, interest: u8) -> u64;
    /// Polls readiness (`dir`: 0 = read, 1 = write). Ready `count` holds an internal clear stamp.
    extern "C" fn fd_poll_ready<'a>(&'a self, token: u64, dir: u8, waker: StableWaker<'a>) -> Step;
    /// Clears readiness after `WouldBlock` (`dir`: 0 = read, 1 = write).
    extern "C" fn fd_clear_ready(&self, token: u64, dir: u8);
    extern "C" fn fd_deregister(&self, token: u64);
}

pub type GivenTokioService = dynptr!(SArc<dyn TokioService + Send + Sync>);

pub enum TokioBridgeKind {}
// SAFETY: unique `KIND` for `GivenTokioService`.
unsafe impl Endpoint for TokioBridgeKind {
    type Form = GivenTokioService;
    const KIND: u64 = 1 << 32 | 0x10;
}

struct AbortWrap(tokio::task::AbortHandle);
impl ForeignAbort for AbortWrap {
    extern "C" fn abort(&self) {
        self.0.abort();
    }
}

struct FutureTask<F>(Pin<Box<F>>);
impl<F: Future<Output = ()> + Send + 'static> ForeignTask for FutureTask<F> {
    extern "C" fn poll<'a>(&'a mut self, waker: StableWaker<'a>) -> u8 {
        waker.with_waker(|w| {
            match catch_unwind(AssertUnwindSafe(|| self.0.as_mut().poll(&mut Context::from_waker(w)))) {
                Ok(Poll::Pending) => PENDING,
                Ok(Poll::Ready(())) | Err(_) => READY,
            }
        })
    }
}

struct BlockingClosure<F>(Option<F>);
impl<F: FnOnce() + Send + 'static> ForeignBlocking for BlockingClosure<F> {
    extern "C" fn run(&mut self) {
        if let Some(f) = self.0.take() {
            let _ = catch_unwind(AssertUnwindSafe(f));
        }
    }
}

#[cfg(unix)]
struct BorrowedRawFd(std::os::fd::RawFd);
#[cfg(unix)]
impl std::os::fd::AsRawFd for BorrowedRawFd {
    fn as_raw_fd(&self) -> std::os::fd::RawFd {
        self.0
    }
}

#[cfg(unix)]
struct FdEntry {
    async_fd: tokio::io::unix::AsyncFd<BorrowedRawFd>,
    read_ready: AtomicU64,
    write_ready: AtomicU64,
}

struct HostTokioService {
    runtime: &'static tokio::runtime::Runtime,
    #[cfg(unix)]
    next_fd_token: AtomicU64,
    #[cfg(unix)]
    fds: Mutex<BTreeMap<u64, std::sync::Arc<FdEntry>>>,
}

impl TokioService for HostTokioService {
    extern "C" fn spawn(&self, mut task: GivenTask) -> GivenAbort {
        let handle = self.runtime.spawn(async move {
            poll_fn(|cx| {
                if task.poll(cx.waker().into()) == READY {
                    Poll::Ready(())
                } else {
                    Poll::Pending
                }
            })
            .await;
        });
        SBox::new(AbortWrap(handle.abort_handle())).into()
    }

    extern "C" fn spawn_blocking(&self, mut job: GivenBlocking) {
        drop(self.runtime.spawn_blocking(move || {
            job.run();
        }));
    }

    extern "C" fn sleep_ns(&self, nanos: u64, wake: GivenWake) -> GivenAbort {
        let handle = self.runtime.spawn(async move {
            tokio::time::sleep(Duration::from_nanos(nanos)).await;
            wake.wake();
        });
        SBox::new(AbortWrap(handle.abort_handle())).into()
    }

    #[allow(deprecated)]
    extern "C" fn fd_register(&self, fd: i32, interest: u8) -> u64 {
        #[cfg(unix)]
        {
            use tokio::io::Interest;
            let _enter = self.runtime.enter();
            let want = match (interest & 1 != 0, interest & 2 != 0) {
                (true, true) => Interest::READABLE | Interest::WRITABLE,
                (false, true) => Interest::WRITABLE,
                _ => Interest::READABLE,
            };
            let Ok(async_fd) = tokio::io::unix::AsyncFd::with_interest(BorrowedRawFd(fd), want) else {
                return 0;
            };
            let token = self.next_fd_token.fetch_add(1, Ordering::Relaxed);
            self.fds.lock().insert(
                token,
                std::sync::Arc::new(FdEntry {
                    async_fd,
                    read_ready: AtomicU64::new(0),
                    write_ready: AtomicU64::new(0),
                }),
            );
            token
        }
        #[cfg(not(unix))]
        {
            let _ = (fd, interest);
            0
        }
    }

    extern "C" fn fd_poll_ready<'a>(&'a self, token: u64, dir: u8, waker: StableWaker<'a>) -> Step {
        #[cfg(unix)]
        {
            let Some(entry) = self.fds.lock().get(&token).cloned() else {
                return Step::of(Poll::Ready(Err(io::Error::new(io::ErrorKind::NotConnected, "unknown reactor token"))));
            };
            waker.with_waker(|w| {
                let _enter = self.runtime.enter();
                let mut cx = Context::from_waker(w);
                let res = if dir == 0 {
                    entry.async_fd.poll_read_ready(&mut cx).map_ok(|mut g| {
                        g.retain_ready();
                        entry.read_ready.fetch_add(1, Ordering::Relaxed) as usize
                    })
                } else {
                    entry.async_fd.poll_write_ready(&mut cx).map_ok(|mut g| {
                        g.retain_ready();
                        entry.write_ready.fetch_add(1, Ordering::Relaxed) as usize
                    })
                };
                Step::of(res)
            })
        }
        #[cfg(not(unix))]
        {
            let _ = (token, dir, waker);
            Step::of(Poll::Ready(Err(io::Error::new(io::ErrorKind::Unsupported, "fd bridge requires unix"))))
        }
    }

    extern "C" fn fd_clear_ready(&self, token: u64, dir: u8) {
        #[cfg(unix)]
        {
            let Some(entry) = self.fds.lock().get(&token).cloned() else {
                return;
            };
            let _enter = self.runtime.enter();
            let noop = std::task::Waker::noop();
            let mut cx = Context::from_waker(noop);
            if dir == 0 {
                if let Poll::Ready(Ok(mut g)) = entry.async_fd.poll_read_ready(&mut cx) {
                    g.clear_ready();
                }
            } else if let Poll::Ready(Ok(mut g)) = entry.async_fd.poll_write_ready(&mut cx) {
                g.clear_ready();
            }
        }
        #[cfg(not(unix))]
        {
            let _ = (token, dir);
        }
    }

    extern "C" fn fd_deregister(&self, token: u64) {
        #[cfg(unix)]
        {
            let _enter = self.runtime.enter();
            drop(self.fds.lock().remove(&token));
        }
        #[cfg(not(unix))]
        {
            let _ = token;
        }
    }
}

pub fn host_tokio_service(runtime: &'static tokio::runtime::Runtime) -> GivenTokioService {
    SArc::new(HostTokioService {
        runtime,
        #[cfg(unix)]
        next_fd_token: AtomicU64::new(1),
        #[cfg(unix)]
        fds: Mutex::new(BTreeMap::new()),
    })
    .into()
}

pub fn install_tokio_bridge(runtime: &'static tokio::runtime::Runtime) -> bool {
    set_bridge::<TokioBridgeKind>(host_tokio_service(runtime))
}

pub fn tokio_bridge() -> Option<GivenTokioService> {
    get_bridge::<TokioBridgeKind>()
}

/// Spawns `future` onto the process-wide `TokioService` if registered, returning an abort handle or giving `future` back.
pub fn spawn_on_bridge<F: Future<Output = ()> + Send + 'static>(future: F) -> Result<GivenAbort, F> {
    let Some(bridge) = tokio_bridge() else {
        return Err(future);
    };
    let task: GivenTask = SBox::new(FutureTask(Box::pin(future))).into();
    Ok(bridge.spawn(task))
}

pub fn spawn_blocking_on_bridge<F: FnOnce() + Send + 'static>(job: F) -> bool {
    let Some(bridge) = tokio_bridge() else {
        return false;
    };
    let boxed: GivenBlocking = SBox::new(BlockingClosure(Some(job))).into();
    bridge.spawn_blocking(boxed);
    true
}

/// A `Future` that sleeps on the host `TokioService` timer wheel without requiring a local Tokio timer driver.
pub async fn sleep_on_bridge(duration: Duration) -> bool {
    let Some(bridge) = tokio_bridge() else {
        return false;
    };
    struct BridgeSleep {
        bridge: Option<GivenTokioService>,
        nanos: u64,
        done: std::sync::Arc<std::sync::atomic::AtomicBool>,
        abort: Option<GivenAbort>,
    }
    impl Future for BridgeSleep {
        type Output = ();
        fn poll(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<()> {
            if self.done.load(Ordering::Acquire) {
                return Poll::Ready(());
            }
            if let Some(abort) = self.abort.take() {
                abort.abort();
            }
            struct FlagWake {
                done: std::sync::Arc<std::sync::atomic::AtomicBool>,
                waker: std::task::Waker,
            }
            impl ForeignWake for FlagWake {
                extern "C" fn wake(&self) {
                    self.done.store(true, Ordering::Release);
                    self.waker.wake_by_ref();
                }
            }
            let wake: GivenWake = SArc::new(FlagWake { done: self.done.clone(), waker: cx.waker().clone() }).into();
            if let Some(bridge) = &self.bridge {
                self.abort = Some(bridge.sleep_ns(self.nanos, wake));
            }
            if self.done.load(Ordering::Acquire) {
                Poll::Ready(())
            } else {
                Poll::Pending
            }
        }
    }
    impl Drop for BridgeSleep {
        fn drop(&mut self) {
            if let Some(abort) = self.abort.take() {
                abort.abort();
            }
        }
    }
    let nanos = duration.as_nanos().min(u128::from(u64::MAX)) as u64;
    BridgeSleep {
        bridge: Some(bridge),
        nanos,
        done: std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false)),
        abort: None,
    }
    .await;
    true
}

// ---- Built-in Trust Roots Bridge (`webpki-roots` zero-copy table) -------------------------------------------

#[stabby::stabby]
#[derive(Clone, Copy)]
pub struct StableTrustAnchor {
    pub subject: Slice<'static, u8>,
    pub subject_public_key_info: Slice<'static, u8>,
    pub has_name_constraints: bool,
    pub name_constraints: Slice<'static, u8>,
}

#[stabby::stabby]
pub trait TrustRootsService {
    extern "C" fn anchors(&self) -> Slice<'static, StableTrustAnchor>;
}

pub type GivenTrustRoots = dynptr!(SArc<dyn TrustRootsService + Send + Sync>);

pub enum TrustRootsBridgeKind {}
// SAFETY: unique `KIND` for `GivenTrustRoots`.
unsafe impl Endpoint for TrustRootsBridgeKind {
    type Form = GivenTrustRoots;
    const KIND: u64 = 1 << 32 | 0x12;
}

struct StaticTrustRoots(&'static [StableTrustAnchor]);
impl TrustRootsService for StaticTrustRoots {
    extern "C" fn anchors(&self) -> Slice<'static, StableTrustAnchor> {
        self.0.into()
    }
}

pub fn install_trust_roots(anchors: &'static [StableTrustAnchor]) -> bool {
    let service: GivenTrustRoots = SArc::new(StaticTrustRoots(anchors)).into();
    set_bridge::<TrustRootsBridgeKind>(service)
}

pub fn install_trust_anchors(
    iter: impl IntoIterator<Item = (&'static [u8], &'static [u8], Option<&'static [u8]>)>,
) -> bool {
    let vec: Vec<StableTrustAnchor> = iter
        .into_iter()
        .map(|(subject, spki, nc)| StableTrustAnchor {
            subject: subject.into(),
            subject_public_key_info: spki.into(),
            has_name_constraints: nc.is_some(),
            name_constraints: nc.unwrap_or(&[]).into(),
        })
        .collect();
    let leaked: &'static [StableTrustAnchor] = Box::leak(vec.into_boxed_slice());
    install_trust_roots(leaked)
}

pub fn trust_roots() -> Option<&'static [StableTrustAnchor]> {
    let service = get_bridge::<TrustRootsBridgeKind>()?;
    Some(service.anchors().into())
}

// ---- Shared `ring` Crypto Provider Bridge -------------------------------------------------------------------

pub const HASH_SHA256: u8 = 1;
pub const HASH_SHA384: u8 = 2;
pub const HASH_SHA512: u8 = 3;

pub const AEAD_AES_128_GCM: u8 = 1;
pub const AEAD_AES_256_GCM: u8 = 2;
pub const AEAD_CHACHA20_POLY1305: u8 = 3;

pub const KX_X25519: u8 = 1;
pub const KX_SECP256R1: u8 = 2;
pub const KX_SECP384R1: u8 = 3;

#[stabby::stabby]
pub trait KxSecret {
    /// Completes key agreement with `peer_pub`, writing the shared secret into `secret_out` and returning its byte length (0 on failure).
    extern "C" fn agree<'a>(&'a mut self, peer_pub: Slice<'a, u8>, secret_out: SliceMut<'a, u8>) -> usize;
}
pub type GivenKxSecret = dynptr!(SBox<dyn KxSecret + Send>);

#[stabby::stabby]
pub trait CryptoService {
    extern "C" fn fill_random<'a>(&'a self, out: SliceMut<'a, u8>) -> bool;
    extern "C" fn hash<'a>(&'a self, alg: u8, input: Slice<'a, u8>, out: SliceMut<'a, u8>) -> usize;
    extern "C" fn hmac<'a>(&'a self, alg: u8, key: Slice<'a, u8>, input: Slice<'a, u8>, out: SliceMut<'a, u8>) -> usize;
    extern "C" fn hkdf_extract<'a>(&'a self, alg: u8, salt: Slice<'a, u8>, ikm: Slice<'a, u8>, prk_out: SliceMut<'a, u8>) -> usize;
    extern "C" fn hkdf_expand<'a>(&'a self, alg: u8, prk: Slice<'a, u8>, info: Slice<'a, u8>, okm_out: SliceMut<'a, u8>) -> bool;
    /// Encrypts `buf[..plain_len]` in place and writes the 16-byte authentication tag into `tag_out`.
    extern "C" fn aead_seal<'a>(
        &'a self,
        alg: u8,
        key: Slice<'a, u8>,
        nonce: Slice<'a, u8>,
        aad: Slice<'a, u8>,
        buf: SliceMut<'a, u8>,
        tag_out: SliceMut<'a, u8>,
    ) -> bool;
    /// Decrypts `buf[..cipher_and_tag_len]` in place, returning the plaintext length or `-1` on authentication failure.
    extern "C" fn aead_open<'a>(
        &'a self,
        alg: u8,
        key: Slice<'a, u8>,
        nonce: Slice<'a, u8>,
        aad: Slice<'a, u8>,
        buf: SliceMut<'a, u8>,
    ) -> isize;
    /// Generates an ephemeral ECDHE keypair (`group`: `KX_*`), writing the public key to `pub_out` (`pub_len_out`) and returning the secret handle.
    extern "C" fn kx_generate<'a>(
        &'a self,
        group: u8,
        pub_out: SliceMut<'a, u8>,
        pub_len_out: &'a mut usize,
    ) -> stabby::option::Option<GivenKxSecret>;
    /// Verifies a TLS signature (`scheme` is RFC 8446 `SignatureScheme` u16 wire code).
    extern "C" fn verify_signature<'a>(
        &'a self,
        scheme: u16,
        public_key: Slice<'a, u8>,
        message: Slice<'a, u8>,
        signature: Slice<'a, u8>,
    ) -> bool;
}

pub type GivenCryptoService = dynptr!(SArc<dyn CryptoService + Send + Sync>);

pub enum CryptoBridgeKind {}
// SAFETY: unique `KIND` for `GivenCryptoService`.
unsafe impl Endpoint for CryptoBridgeKind {
    type Form = GivenCryptoService;
    const KIND: u64 = 1 << 32 | 0x11;
}

pub fn install_crypto_bridge(service: GivenCryptoService) -> bool {
    set_bridge::<CryptoBridgeKind>(service)
}

pub fn crypto_bridge() -> Option<GivenCryptoService> {
    get_bridge::<CryptoBridgeKind>()
}

/// Safe Rust interface for `lith-io` to register the host `ring` provider without depending on `stabby`.
pub trait HostKxSecret: Send + 'static {
    fn agree(&mut self, peer_pub: &[u8], secret_out: &mut [u8]) -> usize;
}

pub trait HostCrypto: Send + Sync + 'static {
    fn fill_random(&self, out: &mut [u8]) -> bool;
    fn hash(&self, alg: u8, input: &[u8], out: &mut [u8]) -> usize;
    fn hmac(&self, alg: u8, key: &[u8], input: &[u8], out: &mut [u8]) -> usize;
    fn hkdf_extract(&self, alg: u8, salt: &[u8], ikm: &[u8], prk_out: &mut [u8]) -> usize;
    fn hkdf_expand(&self, alg: u8, prk: &[u8], info: &[u8], okm_out: &mut [u8]) -> bool;
    fn aead_seal(&self, alg: u8, key: &[u8], nonce: &[u8], aad: &[u8], buf: &mut [u8], tag_out: &mut [u8]) -> bool;
    fn aead_open(&self, alg: u8, key: &[u8], nonce: &[u8], aad: &[u8], buf: &mut [u8]) -> isize;
    fn kx_generate(&self, group: u8, pub_out: &mut [u8]) -> Option<(usize, Box<dyn HostKxSecret>)>;
    fn verify_signature(&self, scheme: u16, public_key: &[u8], message: &[u8], signature: &[u8]) -> bool;
}

struct WrappedKx(Option<Box<dyn HostKxSecret>>);
impl KxSecret for WrappedKx {
    extern "C" fn agree<'a>(&'a mut self, peer_pub: Slice<'a, u8>, mut secret_out: SliceMut<'a, u8>) -> usize {
        let Some(mut kx) = self.0.take() else {
            return 0;
        };
        catch_unwind(AssertUnwindSafe(|| kx.agree(&peer_pub, &mut secret_out))).unwrap_or(0)
    }
}

struct WrappedCrypto<C>(C);
impl<C: HostCrypto> CryptoService for WrappedCrypto<C> {
    extern "C" fn fill_random<'a>(&'a self, mut out: SliceMut<'a, u8>) -> bool {
        catch_unwind(AssertUnwindSafe(|| self.0.fill_random(&mut out))).unwrap_or(false)
    }
    extern "C" fn hash<'a>(&'a self, alg: u8, input: Slice<'a, u8>, mut out: SliceMut<'a, u8>) -> usize {
        catch_unwind(AssertUnwindSafe(|| self.0.hash(alg, &input, &mut out))).unwrap_or(0)
    }
    extern "C" fn hmac<'a>(&'a self, alg: u8, key: Slice<'a, u8>, input: Slice<'a, u8>, mut out: SliceMut<'a, u8>) -> usize {
        catch_unwind(AssertUnwindSafe(|| self.0.hmac(alg, &key, &input, &mut out))).unwrap_or(0)
    }
    extern "C" fn hkdf_extract<'a>(&'a self, alg: u8, salt: Slice<'a, u8>, ikm: Slice<'a, u8>, mut prk_out: SliceMut<'a, u8>) -> usize {
        catch_unwind(AssertUnwindSafe(|| self.0.hkdf_extract(alg, &salt, &ikm, &mut prk_out))).unwrap_or(0)
    }
    extern "C" fn hkdf_expand<'a>(&'a self, alg: u8, prk: Slice<'a, u8>, info: Slice<'a, u8>, mut okm_out: SliceMut<'a, u8>) -> bool {
        catch_unwind(AssertUnwindSafe(|| self.0.hkdf_expand(alg, &prk, &info, &mut okm_out))).unwrap_or(false)
    }
    extern "C" fn aead_seal<'a>(
        &'a self,
        alg: u8,
        key: Slice<'a, u8>,
        nonce: Slice<'a, u8>,
        aad: Slice<'a, u8>,
        mut buf: SliceMut<'a, u8>,
        mut tag_out: SliceMut<'a, u8>,
    ) -> bool {
        catch_unwind(AssertUnwindSafe(|| self.0.aead_seal(alg, &key, &nonce, &aad, &mut buf, &mut tag_out))).unwrap_or(false)
    }
    extern "C" fn aead_open<'a>(
        &'a self,
        alg: u8,
        key: Slice<'a, u8>,
        nonce: Slice<'a, u8>,
        aad: Slice<'a, u8>,
        mut buf: SliceMut<'a, u8>,
    ) -> isize {
        catch_unwind(AssertUnwindSafe(|| self.0.aead_open(alg, &key, &nonce, &aad, &mut buf))).unwrap_or(-1)
    }
    extern "C" fn kx_generate<'a>(
        &'a self,
        group: u8,
        mut pub_out: SliceMut<'a, u8>,
        pub_len_out: &'a mut usize,
    ) -> stabby::option::Option<GivenKxSecret> {
        let res = catch_unwind(AssertUnwindSafe(|| self.0.kx_generate(group, &mut pub_out))).ok().flatten();
        match res {
            Some((len, secret)) => {
                *pub_len_out = len;
                let given: GivenKxSecret = SBox::new(WrappedKx(Some(secret))).into();
                stabby::option::Option::Some(given)
            }
            None => {
                *pub_len_out = 0;
                stabby::option::Option::None()
            }
        }
    }
    extern "C" fn verify_signature<'a>(
        &'a self,
        scheme: u16,
        public_key: Slice<'a, u8>,
        message: Slice<'a, u8>,
        signature: Slice<'a, u8>,
    ) -> bool {
        catch_unwind(AssertUnwindSafe(|| self.0.verify_signature(scheme, &public_key, &message, &signature))).unwrap_or(false)
    }
}

pub fn install_host_crypto<C: HostCrypto>(crypto: C) -> bool {
    let service: GivenCryptoService = SArc::new(WrappedCrypto(crypto)).into();
    install_crypto_bridge(service)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{
        atomic::{AtomicUsize, Ordering},
        Arc,
    };

    #[test]
    fn tokio_service_vtables_run_tasks_blocking_jobs_and_timers() {
        let rt = crate::exec::shared_runtime();
        let service = host_tokio_service(rt);
        let hits = Arc::new(AtomicUsize::new(0));
        let h1 = hits.clone();
        let (tx, rx) = std::sync::mpsc::channel();
        struct DoneWake(std::sync::mpsc::Sender<()>);
        impl ForeignWake for DoneWake {
            extern "C" fn wake(&self) {
                let _ = self.0.send(());
            }
        }
        let (stx, srx) = std::sync::mpsc::channel();
        let _sleep_abort = service.sleep_ns(5_000_000, SArc::new(DoneWake(stx)).into());
        srx.recv_timeout(Duration::from_secs(2)).unwrap();

        let task: GivenTask = SBox::new(FutureTask(Box::pin(async move {
            h1.fetch_add(1, Ordering::SeqCst);
            let _ = tx.send(());
        })))
        .into();
        let _abort = service.spawn(task);
        rx.recv_timeout(Duration::from_secs(2)).unwrap();
        assert_eq!(hits.load(Ordering::SeqCst), 1);

        let (btx, brx) = std::sync::mpsc::channel();
        service.spawn_blocking(SBox::new(BlockingClosure(Some(move || {
            let _ = btx.send(42usize);
        }))).into());
        assert_eq!(brx.recv_timeout(Duration::from_secs(2)).unwrap(), 42);
    }
}
